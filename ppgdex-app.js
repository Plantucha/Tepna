/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   PpgDex · APP  (ppgdex-app.js)
   ────────────────────────────────────────────────────────────────────────
   Glue: multi-file Polar Sense ingest (PPG + companion ACC/GYRO/PPI/MARKER),
   multi-session model (allSessions keyed by floating t0Ms), pipeline
   orchestration, all UI population, and v2.0 exports (single + multi wrapper).
   Depends on window.PPGDSP, window.PPGUI, window.PPGMorph, window.PPGProfile.
   ════════════════════════════════════════════════════════════════════════ */
// ESM-MIGRATION: real import edges to the DSP + render modules (the DSP↔app coupling P5 targets).
// Importing ppgdex-render.js also runs its factory (publishing window.evBadge) before this body's bare
// `evBadge(...)` calls. ppgdex-morph/-profile/-cross stay classic co-loaded (read off window at call time).
import { PPGDSP } from './ppgdex-dsp.js';
import { PPGUI } from './ppgdex-render.js';
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const DSP = PPGDSP,
    UI = PPGUI;
  const ING = window.DexIngest; // §2/§3 (ECG-INGEST-FOLLOWUPS): shared, gate-backed file-ingest classification (dex-ingest.js)
  // foreign / set-aside stream labels for the no-PPG drop report (§2)
  const _PPG_FOREIGN_LABEL = {
    ecg: 'raw ECG (→ ECGDex)',
    spo2: 'SpO₂ pulse-ox (→ OxyDex)',
    cgm: 'glucose CGM (→ GlucoDex)',
    magn: 'magnetometer',
    gyro: 'gyroscope',
    skip: 'non-PPG stream',
    duplicate: 'duplicate PPG'
  };

  let allSessions = {}; // key (t0Ms string) → result object
  /* key → the parsed recording before the settle cut, for the EDF export only. The analysis result
     keeps no raw lanes, and a separate map keeps them out of every result-shaped export. */
  let edfSources = {};
  let activeKey = null;
  let SCOPE = null;
  /* THE NEWEST DROP KEEPS THE VIEW, whichever read ends last (the `SEQ` pattern of `eegdex-app.js`).
     `SEQ` counts each drop and each Clear all. `VIEW_SEQ` is the count of the act that owns the view,
     and `CLEAR_SEQ` is the count of the last Clear all. This page holds many sessions, so an older
     drop that ends late still adds its sessions to the list, and it leaves the view alone. After a
     Clear all it adds nothing. `keptSeq` holds the count of the drop that wrote each session, so an
     older copy of one night never replaces the newer copy. */
  let SEQ = 0,
    VIEW_SEQ = 0,
    CLEAR_SEQ = 0;
  const keptSeq = {};

  // ── filename classification + timestamp ───────────────────────────────────
  // §2/§3 (ECG-INGEST-FOLLOWUPS): classification now delegates to the shared, gate-backed DexIngest.ppgKind
  // (dex-ingest.js — the SAME source the routing-table test covers). ppgKind adds a 'skip' lane for foreign
  // streams the old default-to-'ppg' would have fed to parsePPG → throw / mis-analyze: raw `*_ECG` (→ ECGDex),
  // O2Ring/Wellue SpO₂ (→ OxyDex), Libre/CGM (→ GlucoDex). PPG's companion kinds stay acc/gyro/magn/ppi/marker
  // (the asymmetry to ECG's rr/hr/acc, preserved). Device `*_HR` is still ignored-with-note downstream.
  function classify(name) {
    return ING.ppgKind(name);
  }
  // Floating wall-clock ms (Clock Contract) from a filename stamp. Two ANCHORED patterns, tried in
  // order — mirrors signal-orchestrate.js:fnameStampMs (do NOT collapse back into one loose pattern):
  //   (1) ANCHORED after a Polar device id (`^POLAR_<model>_<id>_`) — an ALL-DIGIT serial can no
  //       longer be misread as the date. The old unanchored `(\d{4})(\d{2})(\d{2})_…` ate the leftmost
  //       8-digit run: on `Polar_Sense_02849638_20260617_010616_PPG.txt` it consumed the serial
  //       `02849638` as year 0284 / month 96 / day 38 → Date.UTC rolled to ~year 0292, ~1734 yr off,
  //       so every ACC/GYRO/MAGN/PPI/marker companion exceeded PICK_MAX_GAP_MS and silently dropped
  //       (motion-gating, respiration, device-PPI cross-check). A LETTERED id (`0C301E3F`) hid it.
  //   (2) Year-restricted general fallback — keeps NON-Polar vendors (Wellue/O2Ring capture-host
  //       names) stamping exactly as before, but requires a plausible `20xx` year so a numeric id can
  //       no longer masquerade as one.
  // Both patterns stay as the ACCEPT TEST, so the two-pattern rule above still binds and this reader
  // still claims exactly the names it claimed. Only the INSTANT changes. `Date.UTC` rolls an
  // out-of-range component onto a real instant (Clock Contract §2.7) — measured on this shape,
  // `20261332_999999` reached 2027-02-05 and `20260230` reached 2026-03-02. The stamp feeds
  // `ING.pickNearestByStamp`, so a fabricated instant mis-picks a companion. PpgDex carries no
  // `clock.js` (CLAUDE.md §👥.3), so the validator comes from `dex-ingest.js`, which this bundle
  // already inlines ahead of this module — NOT from a fourth copy written here.
  function fnameStampMs(name) {
    const s = String(name == null ? '' : name);
    const m = s.match(/^POLAR_[A-Z0-9]+_[A-Z0-9]+_(\d{4})(\d{2})(\d{2})[_-]?(\d{2})(\d{2})(\d{2})/i) || s.match(/(20\d{2})(\d{2})(\d{2})[_-]?(\d{2})(\d{2})(\d{2})/);
    if (m) return ING.stampMk(+m[1], +m[2], +m[3], +m[4], +m[5], +m[6]);
    return null;
  }

  // ── the Muse S Athena headband ────────────────────────────────────────────
  // Its recorder writes one `_RAW.txt` of device frames, and the optical samples exist only inside them.
  // `MuseFrame.OpticsPpg` answers the per-sample PPG layout `parsePPG` already takes. The file is STREAMED:
  // a full night passes the longest string the browser can hold.
  const MUSE_RAW_RE = /^Muse_.*_RAW\.txt$/i;
  const MUSE_REASON = { 'no-row': 'the file is empty', 'no-optical-record': 'it holds no optical record in the layout this app reads' };
  const isMuse = (name) => /^Muse_/i.test(String(name == null ? '' : name));
  // POLARITY. The headband reports received light, which FALLS at systole, so its pulse is inverted on
  // every unit of the model. `orientByRise` picks the other sign on the low-perfusion forehead waveform.
  // Measured 2026-11-23 on 2 nights against the same wearer's arm sensor: the automatic sign reads a
  // night rMSSD of 169 and 119 ms, -1 reads 66 and 53, and the arm sensor reads 43 and 31. The heart
  // rate agrees within 1 bpm on either sign.
  const MUSE_SIGN = -1;
  // TIMING BAND. The forehead foot in the 0.5-8 Hz band rides noise, so rMSSD reads high. The voted beats
  // keep that band and the foot is re-timed in 0.5-3 Hz, the pulse band `cadenceSamples` already uses.
  // Measured on the 7 recordings of 2026-11-15 to 2026-11-22 that overlap a chest ECG, same beats both
  // sides, 5-min epochs: rMSSD +5 to +72 percent at 8 Hz, +1 to +18 percent at 3 Hz, against 27 to 39 ms.
  const MUSE_FOOT_HI_HZ = 3;
  /* EVX-1 (Shrike 351 A2) · THE DECODER'S LOSS TALLY REACHES THE RESULT LINE. The loader read the text
     and dropped `info`, so a recording that lost three hundred records read as a clean file. Each count
     appears only when it is above 0. `unverifiedSteps` are record steps with no host stamp, where the
     8-bit counter cannot see a loss of exactly 256 records. PURE, so the suite reads it with no DOM. */
  function museLossNote(name, info) {
    if (!info) return null;
    const bits = [];
    const n = (k, word) => {
      if (typeof info[k] === 'number' && info[k] > 0) bits.push(info[k] + ' ' + word + (info[k] === 1 ? '' : 's'));
    };
    n('lostRecords', 'lost record');
    n('refusedRows', 'refused row');
    n('unparsable', 'unparsable row');
    n('unverifiedSteps', 'record step with no host stamp to check a loss of 256');
    return bits.length ? name + ': ' + bits.join(', ') : null;
  }
  /* The clock-seam file of a headband recording, ready for `parsePPG`, or null. The primary has the name
     `…_PPG.txt` that the loader gave to the optical samples of `…_RAW.txt`. Only the seam file of the
     same recording is taken: the name of a headband has no device key, so a nearest stamp could take the
     file of another stream. PURE, so the suite reads it with no DOM. */
  function museSeamsOf(primaryName, items, leadMs, toText) {
    if (!/_PPG\.txt$/i.test(primaryName)) return null;
    const want = primaryName.replace(/_PPG\.txt$/i, '_RAWSEAMS.txt').toUpperCase();
    const hit = (items || []).find((p) => String(p.name).toUpperCase() === want);
    return hit && typeof hit.text === 'string' ? { name: hit.name, text: toText(hit.text, leadMs) } : null;
  }
  /* ONE NIGHT, SEVERAL FILES. The recorder of the headband starts a new file at each reconnect, so one
     night can arrive as three recordings. Files of one headband that follow each other within
     `MUSE_JOIN_MS` become ONE optical text, in time order, under the name of the first file. Nothing
     fills the time between them: the device time starts again in each file, so `parsePPG` sees a clock
     restart there, puts the new stretch on the host stamps and names the restart in the result. Files
     that overlap, or whose stamps do not parse, stay apart. `offsetMs` is the start of a file on the
     axis of the joined record. PURE, so the suite reads it with no DOM. */
  const MUSE_JOIN_MS = 3600000;
  function joinMuseNight(items, stampOf) {
    const cut = (t) => t.slice(t.indexOf('\n') + 1);
    const list = items.map((p) => {
      const body = cut(p.text).trimEnd(),
        end = body.indexOf('\n'),
        ts = (line) => (line ? stampOf(line.split(';')[0]) : null);
      return { p, key: p.name.replace(/_\d{8}_?\d{6}_PPG\.txt$/i, ''), from: ts(end < 0 ? body : body.slice(0, end)), to: ts(body.slice(body.lastIndexOf('\n') + 1)) };
    });
    const at = (x) => (x.from == null ? Infinity : x.from); // a file with no stamp goes last
    list.sort((a, b) => (at(a) === at(b) ? 0 : at(a) - at(b)));
    const nights = [];
    for (const one of list) {
      const night = nights.find((n) => {
        const last = n[n.length - 1];
        return last.key === one.key && last.to != null && one.from != null && one.from >= last.to && one.from - last.to <= MUSE_JOIN_MS;
      });
      if (night) night.push(one);
      else nights.push([one]);
    }
    return nights.map((n) => {
      if (n.length === 1) return n[0].p;
      return {
        ...n[0].p,
        text: n.map((x, i) => (i ? cut(x.p.text) : x.p.text).trimEnd()).join('\n') + '\n',
        museParts: n.map((x, i) => ({ name: x.p.name, offsetMs: x.from - n[0].from, gapMs: i ? x.from - n[i - 1].to : 0 }))
      };
    });
  }
  /* The seam files of a joined night as one text. Each counts from the start of its own file, so its lead
     moves back by the start of that file. One absent file leaves the seams of the night unknown. */
  function museNightSeams(pf, seamsOf) {
    const parts = (pf.museParts || [{ name: pf.name, offsetMs: 0 }]).map((x) => seamsOf(x.name, x.offsetMs));
    if (parts.some((x) => !x)) return null;
    return { name: parts[0].name, names: parts.map((x) => x.name), text: parts.map((x) => x.text).join('\n') };
  }
  function museJoinNote(pf) {
    if (!pf.museParts) return null;
    const lost = Math.round(pf.museParts.reduce((sum, x) => sum + x.gapMs, 0) / 1000);
    return pf.museParts.length + ' Muse files are one recording; ' + (lost < 120 ? lost + ' s' : Math.round(lost / 60) + ' min') + ' between them have no signal';
  }

  /* ════════════════════════════════════════════════════════════════════════
     THE LANE — one recording is read and analysed off the page's thread
     ────────────────────────────────────────────────────────────────────────
     `_ppgSteps` holds the whole work: the optical rows of a headband file, the parse, the analysis. Its
     text travels to a worker beside the page's own inline modules, so there is one analysis and no copy.
     It reads nothing of this file. The page runs the same steps on its own thread when no worker answers:
     an unbuilt page has no inline text, and a worker without one of its modules refuses by name.
     ════════════════════════════════════════════════════════════════════════ */
  function _ppgSteps(/** @type {any} */ w) {
    let held = null; // the parsed recording, between `parse` and `finish`
    return {
      async optics(/** @type {any} */ d, /** @type {any} */ say) {
        const reader = d.file.stream().pipeThrough(new TextDecoderStream()).getReader();
        const ppg = new w.MuseFrame.OpticsPpg({
          hostMs: (s) => {
            const ts = w.PPGDSP.parseTimestamp(s);
            return ts ? ts.tMs : null;
          }
        });
        for (let read = 0; ; ) {
          const { done, value } = await reader.read();
          if (done) return ppg.finish();
          ppg.push(value);
          read += value.length; // the frame file is plain ASCII: one character is one byte
          say(null, null, read);
        }
      },
      parse(/** @type {any} */ d) {
        held = d.opts ? w.PPGDSP.parsePPG(d.text, { runsText: d.opts.runsText, seamsText: d.opts.seamsText }) : w.PPGDSP.parsePPG(d.text);
        return held;
      },
      async finish(/** @type {any} */ d, /** @type {any} */ say) {
        const DSP = w.PPGDSP,
          { acc, accruns, gyro, magn, ppi } = d.texts;
        // §3.2 — the ACC's own `_ACCRUNS.txt`, when the drop carried one, so a held run is not read as stillness.
        held.acc = acc == null ? null : accruns != null ? DSP.parseSensorXYZ(acc, { runsText: accruns }) : DSP.parseSensorXYZ(acc);
        held.gyro = gyro == null ? null : DSP.parseSensorXYZ(gyro);
        held.magn = magn == null ? null : DSP.parseSensorXYZ(magn);
        held.devicePPI = ppi == null ? null : DSP.parseDevicePPI(ppi);
        Object.assign(held, d.facts);
        const rec = DSP.settleRecord(held); // the edge-settle floor, before any channel is detected
        // §2b: detect the 3 optical channels concurrently in the Worker pool (byte-identical
        // serial fallback when Worker is unavailable — the headless/gated path); analyze() then
        // reuses rec._preChannels for the consensus merge + HRV.
        say(42, 'Finding the pulses in each light channel…');
        rec._preChannels = d.sign == null ? await DSP.detectChannelsAsync(rec) : rec.ch.map((c) => DSP.detectChannel(c, rec.fs, d.sign));
        return DSP.analyze(rec, say);
      }
    };
  }
  const LANE_SCRIPTS = [
    'clock.js',
    'kernel-constants.js',
    'signal-frame.js',
    'export-schema.js',
    'dex-export.js',
    'metric-registry.js',
    'ppgdex-registry.js',
    'muse-frame.js',
    'sq-table.js',
    'ppgdex-dsp.js',
    'ppgdex-morph.js'
  ];
  const LANE_NEEDS = ['DexClock', 'DexKernel', 'SignalFrame', 'MetricRegistry', 'PpgRegistry', 'MuseFrame', 'SQTable', 'PPGDSP', 'PPGMorph'];
  /* The body of the worker. A refusal of a parser keeps the fields it carries: the ring twin reads them. */
  function _laneBody(/** @type {any} */ w, /** @type {string[]} */ needs, /** @type {any} */ makeSteps) {
    let steps = null;
    w.onmessage = async (/** @type {any} */ e) => {
      const { id, step, data } = e.data;
      try {
        if (!steps) {
          if (w.__dexEsm) w.__dexEsm.require('ppgdex-dsp.js');
          const absent = needs.filter((n) => w[n] == null);
          if (absent.length) throw new Error('not in the worker: ' + absent.join(', '));
          steps = makeSteps(w);
        }
      } catch (err) {
        w.postMessage({ id, cannot: err.message || String(err) });
        return;
      }
      let out;
      try {
        out = await steps[step](data, (pct, msg, read) => w.postMessage({ id, pct, msg, read }));
      } catch (err) {
        w.postMessage({ id, refused: { ...err, message: (err && err.message) || String(err) } });
        return;
      }
      try {
        if (out && out._fmt) out._fmt = null; // four functions of the DSP: the page puts its own back
        w.postMessage({ id, out });
      } catch (err) {
        w.postMessage({ id, cannot: err.message || String(err) });
      }
    };
  }
  let _laneURL = null;
  function _laneWorker() {
    if (typeof Worker === 'undefined') return null;
    if (_laneURL === null) {
      const src = LANE_SCRIPTS.map((n) => {
        const el = document.querySelector('script[data-inline-src="' + n + '"]');
        return el ? el.textContent : '';
      });
      const body = 'self.window = self;\n' + src.join('\n;\n') + '\n;(' + _laneBody + ')(self, ' + JSON.stringify(LANE_NEEDS) + ', ' + _ppgSteps + ');';
      _laneURL = src.every((t) => t.trim()) ? URL.createObjectURL(new Blob([body], { type: 'application/javascript' })) : '';
    }
    return _laneURL ? new Worker(_laneURL) : null;
  }
  /* One lane for each drop. `run(step, data, say)` answers what the step answers, or throws its refusal.
     When the worker cannot do a step, the page does it, and first repeats the parse that the worker held.
     A worker can die with no word. After `quietSec` seconds with no message, the step throws that reason, and the
     next step gets a new worker. */
  function openLane(/** @type {number} */ quietSec) {
    let worker = null,
      here = null,
      parsedFrom = null,
      broken = null, // why the worker stopped: it can stop while no step waits for it
      failed = (/** @type {string} */ _why) => {},
      drop = (/** @type {Error} */ _why) => {}, // ends the step that waits
      watch = 0,
      n = 0;
    const hire = () => {
      try {
        worker = _laneWorker();
        if (worker)
          worker.onerror = (e) => {
            if (e.preventDefault) e.preventDefault();
            broken = e.message || 'the worker stopped';
            failed(broken);
          };
      } catch (_e) {
        worker = null; // the page does the work
      }
    };
    hire();
    const away = (step, data, say) =>
      new Promise((resolve, reject) => {
        const id = ++n;
        failed = (why) => resolve({ cannot: why });
        drop = reject;
        if (broken) {
          failed(broken);
          return;
        }
        let still = 0,
          last = performance.now();
        watch = setInterval(() => {
          // a tab in the background or a computer that sleeps does not count as silence
          const t = performance.now();
          still += Math.min(t - last, 2000) / 1000;
          last = t;
          if (still < quietSec) return;
          clearInterval(watch);
          worker.terminate();
          hire();
          reject(new Error('no answer from the calculation in ' + quietSec + ' s'));
        }, 1000);
        worker.onmessage = (e) => {
          const m = e.data;
          if (m.id !== id) return;
          still = 0;
          if ('out' in m || m.cannot) resolve(m);
          else if (m.refused) reject(Object.assign(new Error(m.refused.message), m.refused));
          else say(m.pct, m.msg, m.read);
        };
        worker.postMessage({ id, step, data });
      });
    return {
      async run(/** @type {string} */ step, /** @type {any} */ data, /** @type {any} */ say) {
        if (worker) {
          const got = await away(step, data, say).finally(() => clearInterval(watch));
          if (!got.cannot) {
            if (step === 'parse') parsedFrom = data;
            if (step === 'finish') got.out._fmt = { fmtClock: DSP.fmtClock, fmtClockSec: DSP.fmtClockSec, fmtDate: DSP.fmtDate, fmtDateTime: DSP.fmtDateTime };
            document.body.dataset.lane = 'worker';
            return got.out;
          }
          console.warn('PpgDex: the page does this work itself —', got.cannot);
          worker.terminate();
          worker = null;
        }
        document.body.dataset.lane = 'page';
        if (!here) {
          here = _ppgSteps(window);
          if (step === 'finish' && parsedFrom) here.parse(parsedFrom);
        }
        return here[step](data, say);
      },
      end() {
        if (worker) worker.terminate();
        worker = null;
        drop(new Error('stopped')); // a step that waits ends here
      }
    };
  }

  // ── multi-part split files ────────────────────────────────────────────────
  // Polar Sensor Logger writes long streams as `…_PPG_part01of15.txt` … `…of15`.
  // Each part repeats the header line; without merging, PpgDex would treat every
  // part as a separate, fragmentary session. The fold (group by part-stripped base,
  // concatenate in numeric part order, header from part 1 only) now lives in
  // PPGDSP.mergeMultipart — pure + unit-tested in both runners. Companions
  // (ACC/GYRO/MAGN/PPI) that arrive split are merged the same way.

  // ════════════════════════════════════════════════════════════════════════
  //  INGEST — accept a FileList; group PPG sessions + attach companions
  // ════════════════════════════════════════════════════════════════════════
  /* The pick between the two files of one ring session reads names and sizes, before any parse. So it can
     keep a raw file that `parsePPG` then refuses, and set aside the pleth twin that reads the same session.
     These two put the twin back. `ringTwinOf` finds the pleth file that the pick set aside for this raw
     file; it answers `null` for every other primary. `ringRawRefusalOf` is what the session keeps of the
     refusal: the raw file, its named reason, and the rate and the reply count when the parser read them. */
  function ringTwinOf(name, dropped) {
    const twin = String(name).replace(/_PPG2W(\.[^.]*)$/i, '_PPG$1');
    if (twin === String(name)) return null;
    return (dropped || []).find((f) => f.name === twin) || null;
  }
  function ringRawRefusalOf(name, e) {
    return {
      file: name,
      reason: (e && e.reason) || 'parse-refused',
      message: (e && e.message) || String(e),
      fs: e && Number.isFinite(e.fs) ? e.fs : null,
      replies: e && Number.isFinite(e.replies) ? e.replies : null
    };
  }

  /* The question before very large files. A made-up night of 105 MB took 4 seconds on the computer that measured
     it, so 1,000 MB take most of a minute, and they hold much memory. */
  const ASK_MB = 1000,
    MB_PER_SEC = 20;
  /* The files behind each session. A file that is behind none of them leaves the record of inputs, so no export
     names it. */
  const filesOf = new Map(); // key of the session → its files
  function leaveFiles(files) {
    const held = new Set([...filesOf.values()].flat()),
      out = files.filter((f) => !held.has(f));
    if (out.length && window.GangliorProvenance) window.GangliorProvenance.takeBack(out);
  }
  const museText = (name) => name.replace(/_RAW\.txt$/i, '_PPG.txt'); // the optical rows of a headband file have this name
  function loadFiles(fileList) {
    const picked = ING.pickRingWave(Array.from(fileList || []));
    const files = picked.kept;
    if (!files.length) return;
    const mb = files.reduce((a, f) => a + f.size, 0) / 1e6;
    window.DexLoad.large({
      mb,
      limit: ASK_MB,
      sec: mb / MB_PER_SEC,
      more: 'You can stop it at any time.',
      go: () => readFiles(picked, mb),
      stop: () => showErr('Not read, because you answered no: ' + files.map((f) => f.name).join(', ') + '.')
    });
  }
  function readFiles(picked, mb) {
    const files = picked.kept;
    const seq = ++SEQ;
    const lane = openLane(Math.round(60 + 3 * mb));
    const rawBytes = files.filter((f) => MUSE_RAW_RE.test(f.name)).reduce((a, f) => a + f.size, 0);
    const allBytes = files.reduce((a, f) => a + f.size, 0);
    const loose = []; // the files of each session that another one took the place of
    let stopped = false; // a person pressed Stop: the sessions that are ready stay, and the rest is not read
    const barOff = () => {
      $('prog').classList.remove('show');
      $('proc').textContent = '';
    };
    UI.load.begin(seq, {
      kind: !rawBytes ? 'file' : rawBytes === allBytes ? 'headband' : 'mixed',
      mb,
      stop: () => {
        stopped = true;
        lane.end();
        barOff();
        // the other files gave nothing to the page, so no export names them
        leaveFiles(files.concat(picked.dropped));
        showErr('The load was stopped. No session was added.');
      }
    });
    $('alert').classList.remove('show'); // the message of an earlier load
    let shown = null; // the session of this drop that the page opened with, while the others are still read
    const progress = (pct, msg) => {
      if (stopped || seq < CLEAR_SEQ) return;
      UI.load.step(seq, pct, msg);
      progressBar(pct, msg);
    };
    progress(6, 'Reading ' + files.length + ' file' + (files.length > 1 ? 's' : '') + '…');
    const museRefused = []; // a Muse recording that answered no PPG, named in the result line
    const museLeadMs = {}; // per optical primary, the device time from the first packet to the first optical sample
    const museJoined = []; // the files of one night that became one recording, named in the result line
    const museLoss = []; // EVX-1 · a Muse recording's link loss, named in the result line
    const refused = []; // PS-2 A5: each file this drop refused, named on the refusal line
    const readPlain = (f) => f.text().then((text) => ({ name: f.name, text, kind: classify(f.name), stampMs: fnameStampMs(f.name) }));
    Promise.all(files.filter((f) => !MUSE_RAW_RE.test(f.name)).map(readPlain))
      .then(async (parsed) => {
        // One Muse recording at a time: each is up to 400 MB of text, and only its optical rows are kept.
        const optical = [];
        let rawDone = 0;
        for (const f of files.filter((x) => MUSE_RAW_RE.test(x.name))) {
          progress(10, 'Reading the Muse optical channels · ' + f.name + '…');
          const got = await lane.run('optics', { file: f }, (_p, _m, read) => UI.load.read(seq, (rawDone + read) / rawBytes));
          if (stopped || seq < CLEAR_SEQ) return;
          rawDone += f.size;
          const name = museText(f.name);
          const lossNote = museLossNote(f.name, got.info);
          if (got.text && lossNote) museLoss.push(lossNote);
          if (got.info && got.info.leadNs != null) museLeadMs[name] = got.info.leadNs / 1e6;
          if (got.text) optical.push({ name, text: got.text, kind: classify(name), stampMs: fnameStampMs(name) });
          else museRefused.push(f.name + ' (' + (MUSE_REASON[got.reason] || got.reason) + ')');
        }
        if (stopped || seq < CLEAR_SEQ) return;
        for (const p of joinMuseNight(optical, (raw) => (DSP.parseTimestamp(raw) || { tMs: null }).tMs)) {
          parsed.push(p);
          const joined = museJoinNote(p);
          if (joined) museJoined.push(joined);
        }
        if (!parsed.length && museRefused.length) {
          showErr('No PPG in ' + museRefused.join(', ') + '.');
          showRefusal(museRefused);
          progress(0, '');
          return;
        }
        // SELF-INGEST: a PpgDex OWN ganglior.node-export among the drop → review mode (a faithful VIEW of the
        // stored hrv/quality summary, no recompute). Foreign JSON falls through to the normal classify/skip path.
        /* The line of the missing parts belongs to the drop that owns the view. An older drop that ends
           late adds its own text behind that line and does not clear it. */
        if (seq >= VIEW_SEQ) showPartGap('');
        try {
          if (seq >= VIEW_SEQ && typeof ppgClearReview === 'function') ppgClearReview();
        } catch (_pc) {}
        for (const _p of parsed) {
          if (!/\.json$/i.test(_p.name || '') && (_p.text || '').replace(/^\uFEFF/, '').trimStart()[0] !== '{') continue;
          let _j = null;
          try {
            _j = JSON.parse(_p.text);
          } catch (_pe) {}
          if (_j && _j.schema && _j.schema.name === 'ganglior.node-export' && ((_j.schema.node || '') + '').trim() === 'PpgDex') {
            const _res = window.PpgDex && typeof window.PpgDex.loadOwnExport === 'function' ? window.PpgDex.loadOwnExport(_j) : null;
            if (_res && _res.ok) {
              if (seq < VIEW_SEQ) return;
              VIEW_SEQ = seq;
              if (typeof ppgRenderReview === 'function') ppgRenderReview(_res);
              if (typeof showOK === 'function') showOK('Loaded PpgDex export \u2014 review mode (not recomputed).');
              progress(0, '');
              return;
            }
          }
        }
        const absentText = DSP.partsAbsentText(parsed.map((p) => p.name));
        parsed = DSP.mergeMultipart(parsed); // fold `…_partNNofMM.txt` into one stream per base
        showPartGap([seq < VIEW_SEQ ? partGapText() : '', absentText, DSP.partsRefusedText(parsed)].filter(Boolean).join(' '));
        // §1 (ECG-INGEST-FOLLOWUPS-III): the loadFiles ORCHESTRATION — classify → foreign/skip set-aside →
        // duplicate-session de-dupe → per-primary device-ELIGIBILITY — is now the shared, headless, NAME-only
        // DexIngest.planIngestPpg (dex-ingest.js), the SAME source a Dex-Test-Suite group covers DIRECTLY (the
        // mixed Sense+H10 split + the duplicate-`_PPG` set-aside; the equiv gate drives compute({text}) and
        // render-coverage drives genSynthetic — NEITHER a multi-file drop). It is NAME-only, so the byte-reading
        // first-line content-sniff (defence in depth, mirrors ECGDex) stays HERE and feeds verdicts via
        // opts.sniffedForeign: a file that DEFAULTED to 'ppg' (PPG-ish or suffix-less name) but whose FIRST LINE
        // names a foreign stream (raw ECG / O2Ring SpO₂ / Libre CGM / a sensor axis) must not reach parsePPG.
        const sniffedForeign = {};
        parsed.forEach((p) => {
          if (p.kind === 'ppg') {
            const fk = ING.sniffFirstLine((p.text || '').split(/\r?\n/)[0]);
            if (fk && fk !== 'ppg') sniffedForeign[p.name] = fk;
          }
        });
        const plan = ING.planIngestPpg(parsed, { sniffedForeign });
        // the ring file of each session that the other ring file replaces
        let skipped = plan.skipped.concat(picked.dropped.map((f) => ({ name: f.name, kind: 'duplicate' }))); // foreign + sniff-foreign + duplicate-session (set aside, reported)
        // Deduped real PPG primaries: the longest first, so the page opens with the night, and a headband last.
        const ppgFiles = plan.ppgPrimaries.slice().sort((a, b) => Number(isMuse(a.name)) - Number(isMuse(b.name)) || b.text.length - a.text.length);
        if (plan.hr.length)
          showOK('Ignored ' + plan.hr.length + ' Polar `*_HR.txt` device-HR file' + (plan.hr.length > 1 ? 's' : '') + ' — PpgDex analyzes the raw PPG waveform; drop the matching `*_PPG.txt`.');
        if (!ppgFiles.length) {
          reportNoPPG(skipped);
          showRefusal(skipped.length ? skipped.map((x) => x.name) : files.map((x) => x.name));
          progress(0, '');
          return;
        }
        let added = 0,
          lastKey = null;
        const addedKeys = [],
          rawRefused = []; // each raw ring file that refused and whose pleth twin answered
        for (let pi = 0; pi < ppgFiles.length && !stopped; pi++) {
          let pf = ppgFiles[pi];
          let eligible = plan.eligibleByPrimary[pf.name] || {};
          let ringRawRefusal = null; // the refused raw file of a session that its pleth twin answers
          UI.load.part(
            seq,
            pi,
            ppgFiles.map((x) => x.text.length)
          );
          progress(20 + (pi / ppgFiles.length) * 20, 'Parsing PPG · ' + pf.name + '…');
          /* One primary with its own two sidecars. The raw ring file and its pleth twin each take this road. */
          const parseOne = async () => {
            // SAMPLE-VALIDITY-ENVELOPE §3.2 — the `…_PPGRUNS.txt` validity sidecar is picked BEFORE the parse
            // (its text must reach parsePPG itself), so the nearest pick uses the FILENAME stamp, not the
            // parsed rec.t0Ms the other companions use below. Absent → the exact single-argument call as before.
            const runs = isMuse(pf.name) ? null : ING.pickNearestByStamp(eligible.runs || [], pf.stampMs);
            // SEAM-SIDECAR-CONSUMPTION §4 — the `…_PPGSEAMS.txt` clock-seam sidecar is picked the same way and
            // for the same reason: parsePPG itself reads it, so the pick cannot wait for the parsed rec.t0Ms.
            // Absent → `_ppgSeamState` reads seams UNKNOWN (never zero), per the owner's 2026-11-05 ruling.
            const seams = isMuse(pf.name)
              ? museNightSeams(pf, (name, at) => museSeamsOf(name, parsed, museLeadMs[name] - at, DSP.museSeamsText))
              : ING.pickNearestByStamp(eligible.seams || [], pf.stampMs);
            // Both sidecars ride in ONE options object, as the two adapters pass them: a `null` member is
            // what the parser already reads as "the drop carried none", and the single-argument call is kept
            // for a drop with neither, so a no-sidecar parse stays byte-identical.
            const opts = runs || seams ? { runsText: runs && typeof runs.text === 'string' ? runs.text : null, seamsText: seams && typeof seams.text === 'string' ? seams.text : null } : null;
            const got = await lane.run('parse', { text: pf.text, opts }, progress);
            return { rec: got, runsF: runs, seamsF: seams };
          };
          let rec, runsF, seamsF;
          try {
            try {
              ({ rec, runsF, seamsF } = await parseOne());
            } catch (e) {
              const twin = ringTwinOf(pf.name, picked.dropped);
              if (!twin || stopped) throw e;
              ringRawRefusal = ringRawRefusalOf(pf.name, e);
              progress(20 + (pi / ppgFiles.length) * 20, 'Parsing PPG · ' + twin.name + '…');
              pf = await readPlain(twin);
              if (seq < CLEAR_SEQ) return;
              if (stopped) break;
              // The planner sees the twin in place of the raw file, so the twin takes the companions of a pleth.
              eligible = ING.planIngestPpg(parsed.filter((p) => p.kind !== 'ppg').concat(pf)).eligibleByPrimary[pf.name] || {};
              skipped = skipped.filter((x) => !(x.kind === 'duplicate' && x.name === twin.name));
              ({ rec, runsF, seamsF } = await parseOne());
            }
          } catch (e) {
            if (seq < CLEAR_SEQ) return;
            if (stopped) break;
            showErr(e.message || String(e));
            refused.push(pf.name + ' (' + (e.message || String(e)) + ')');
            if (ringRawRefusal) refused.push(ringRawRefusal.file + ' (' + ringRawRefusal.message + ')'); // neither ring file answered
            continue;
          }
          if (seq < CLEAR_SEQ) return;
          if (stopped) break;
          rec.source = 'file';
          rec.fname = pf.name;
          const muse = isMuse(pf.name);
          if (muse) rec.site = 'forehead'; // the headband fixes the limb; a strap does not
          // §1 (ECG-INGEST-FOLLOWUPS-III): device ELIGIBILITY (only SAME-device sidecars are candidates for
          // this `_PPG` — a Verity-Sense arm session dropped alongside an H10 session no longer cross-pairs an
          // H10 `_ACC`) is now decided by planIngestPpg; plan.eligibleByPrimary already device-filtered this
          // primary's candidates per kind. The nearest-stamp pick stays HERE because it needs the PARSED
          // rec.t0Ms a NAME-only planner can't see (a bare / non-Polar candidate stayed eligible → nearest).
          // The headband's name carries no device id the planner reads, so every Polar companion in the drop
          // stays eligible for it. None is its own, so it takes none.
          const elig = muse ? {} : eligible;
          // §1 (ECG-INGEST-FOLLOWUPS-IV): the nearest-stamp PICK over the device-eligible candidates is now
          // the shared headless DexIngest.pickNearestByStamp (gate-backed); the parsed rec.t0Ms (else the
          // filename stamp) is the reference a NAME-only planner can't see, so it is still resolved HERE.
          const nearest = (kind) => ING.pickNearestByStamp(elig[kind] || [], rec.t0Ms || pf.stampMs);
          const accF = nearest('acc'),
            gyroF = nearest('gyro'),
            magF = nearest('magn'),
            ppiF = nearest('ppi'),
            markF = nearest('marker'),
            accRunsF = accF ? nearest('accruns') : null;
          const textOf = (f) => (f ? f.text : null);
          const texts = { acc: textOf(accF), accruns: textOf(accRunsF), gyro: textOf(gyroF), magn: textOf(magF), ppi: textOf(ppiF) }; // the lane parses them
          rec.companions = { acc: accF ? accF.name : null, gyro: gyroF ? gyroF.name : null, magn: magF ? magF.name : null, ppi: ppiF ? ppiF.name : null, marker: markF ? markF.name : null };
          rec.companions.runs = runsF ? runsF.name : null; // §3.2 — which validity sidecar fed parsePPG, or none
          rec.companions.accruns = accRunsF ? accRunsF.name : null; // and which one fed the ACC parse
          rec.companions.seams = seamsF ? seamsF.name : null; // §4 — which clock-seam sidecar fed parsePPG, or none
          // the planner sets a `_RAWSEAMS` file aside by its name; one that fed a parse was not set aside
          if (seamsF && isMuse(pf.name)) skipped = skipped.filter((x) => !seamsF.names.includes(x.name));
          if (markF) {
            const rows = markF.text.split(/\r?\n/);
            const mk = [];
            for (const line of rows) {
              const t = line.trim();
              if (!t) continue;
              const p = t.split(';');
              if (p.length < 2) continue;
              const ts = DSP.parseTimestamp(p[0]);
              if (!ts) continue;
              const type = (p[1] || '').trim();
              if (rec.t0Ms != null) mk.push({ relSec: (ts.tMs - rec.t0Ms) / 1000, type });
            }
            rec.markers = mk;
          }
          let r;
          const recWhole = rec; // the raw lanes the EDF export writes, before the settle cut
          try {
            if (muse) rec.footHiHz = MUSE_FOOT_HI_HZ;
            const facts = {};
            for (const k of ['source', 'fname', 'site', 'companions', 'markers', 'footHiHz']) if (rec[k] !== undefined) facts[k] = rec[k];
            r = await lane.run('finish', { texts, facts, sign: muse ? MUSE_SIGN : null }, progress);
            if (seq < CLEAR_SEQ) return;
            if (stopped) break;
            if (muse) r.opticalDevice = 'Muse';
            r.ringRawRefusal = ringRawRefusal;
            r.fileParts = pf.fileParts || null; // which parts of a split recording the export must name
          } catch (e) {
            if (seq < CLEAR_SEQ) return;
            if (stopped) break;
            showErr(e.message || String(e));
            refused.push(pf.name + ' (' + (e.message || String(e)) + ')');
            if (ringRawRefusal) refused.push(ringRawRefusal.file + ' (' + ringRawRefusal.message + ')'); // neither ring file answered
            continue;
          }
          const key = r.t0Ms != null ? String(r.t0Ms) : 'nodate_' + pf.name;
          const names = new Set([pf.name, ...(pf.museParts || []).map((x) => x.name), ...Object.values(rec.companions), ...((seamsF && seamsF.names) || [])]);
          const behind = files.concat(picked.dropped).filter((f) => names.has(MUSE_RAW_RE.test(f.name) ? museText(f.name) : f.name) || names.has((DSP.partKey(f.name) || {}).base));
          if (keptSeq[key] > seq && allSessions[key]) {
            loose.push(...behind);
            continue;
          }
          loose.push(...(filesOf.get(key) || []));
          filesOf.set(key, behind);
          // the lane reads a headband file as a stream, and the hook of the reads does not see that
          if (window.GangliorProvenance) for (const f of behind) if (MUSE_RAW_RE.test(f.name)) window.GangliorProvenance.noteInput(f);
          keptSeq[key] = seq;
          allSessions[key] = r;
          edfSources[key] = { ch: recWhole.ch, amb: recWhole.amb, relSec: recWhole.relSec, relSecFilledRows: recWhole.relSecFilledRows, fs: recWhole.fs, t0Ms: recWhole.t0Ms };
          lastKey = key;
          addedKeys.push(key);
          if (ringRawRefusal) rawRefused.push(ringRawRefusal);
          added++;
          /* The first session that is ready opens the page, and the others follow behind it. A headband
             waits: it is the second opinion, and it leads only a drop that holds nothing else. */
          if (shown === null && !muse && pi < ppgFiles.length - 1 && seq >= VIEW_SEQ) {
            VIEW_SEQ = seq;
            shown = activeKey = key;
            await renderInTurns(r);
            if (seq < CLEAR_SEQ) return;
          }
        }
        leaveFiles(loose);
        /* PS-2 A5 — a refusal outlives the 9 s alert. The line stays until a drop refuses nothing. */
        if (refused.length || museRefused.length) showRefusal(refused.concat(museRefused));
        else if (added && seq >= VIEW_SEQ) clearRefusal();
        if (added) {
          /* Show the LONGEST session of this drop, not the last one parsed. A night handed over with
             its next-morning fragment parsed the 3-min fragment last, so the overnight recording sat
             behind a chip and the headline read a few pulses (audit 2026-11-11, night 2026-11-04). */
          let best = lastKey;
          const isBand = (k) => !!(allSessions[k] && allSessions[k].opticalDevice === 'Muse');
          for (const k of addedKeys) {
            /* The headband is the second opinion: it leads only a drop that holds nothing else. */
            if (isBand(k) !== isBand(best)) {
              if (isBand(best)) best = k;
              continue;
            }
            const d = allSessions[k] && allSessions[k].durSec;
            const bd = allSessions[best] && allSessions[best].durSec;
            if (Number.isFinite(d) && !(Number.isFinite(bd) && bd >= d)) best = k;
          }
          const late = seq < VIEW_SEQ;
          if (!late) {
            VIEW_SEQ = seq;
            if (shown === null || activeKey === shown) activeKey = best; // a session that the person opened meanwhile stays
            if (activeKey === shown) {
              renderSwitcher();
              renderCrossNight();
            } else await renderInTurns(allSessions[activeKey]);
            try {
              localStorage.setItem('ppgdex_active', activeKey);
            } catch {}
          } else if (activeKey && allSessions[activeKey]) renderSession(allSessions[activeKey]); // the list grew, the view stays
          let msg = (stopped ? 'The load was stopped. ' : '') + 'Analyzed ' + added + ' session' + (added > 1 ? 's' : '') + ' · ' + Object.keys(allSessions).length + ' loaded total.';
          if (skipped.length) {
            const dups = skipped.filter((s) => s.kind === 'duplicate').length,
              fors = skipped.length - dups,
              bits = [];
            if (fors) bits.push(fors + ' foreign/non-PPG');
            if (dups) bits.push(dups + ' duplicate' + (dups > 1 ? 's' : ''));
            msg += ' Ignored ' + bits.join(' + ') + '.';
          }
          if (rawRefused.length) msg += ' The raw ring file refused and the pleth file answered: ' + rawRefused.map((x) => x.file + ' (' + x.reason + ')').join(', ') + '.';
          if (museRefused.length) msg += ' No PPG in ' + museRefused.join(', ') + '.';
          if (museJoined.length) msg += ' ' + museJoined.join('; ') + '.';
          if (museLoss.length) msg += ' Muse link loss: ' + museLoss.join('; ') + '.';
          if (late) msg += ' The view stays on the newer drop.';
          showOK(msg);
          UI.load.end(seq, true);
        }
        setTimeout(barOff, 700);
      })
      .catch((e) => {
        if (stopped || seq < CLEAR_SEQ) return;
        showErr(e.message || String(e));
        showRefusal(files.map((x) => x.name + ' (' + (e.message || String(e)) + ')'));
        progress(0, '');
      })
      .finally(() => {
        lane.end();
        UI.load.end(seq);
      });
  }
  // §2 no-PPG report: distinguish "a foreign file was dropped" (route to the right Dex) from a truly
  // empty / unrecognized drop, instead of the old generic "No PPG file found".
  function reportNoPPG(skipped) {
    if (!skipped || !skipped.length) {
      showErr('No PPG file found. Drop a Polar Sense `*_PPG.txt` (Phone timestamp;sensor ns;ch0;ch1;ch2;ambient).');
      return;
    }
    const counts = {};
    skipped.forEach((s) => {
      const l = _PPG_FOREIGN_LABEL[s.kind] || 'non-PPG';
      counts[l] = (counts[l] || 0) + 1;
    });
    const summary = Object.keys(counts)
      .map((l) => counts[l] + '× ' + l)
      .join(', ');
    if (skipped.some((s) => s.kind === 'ecg'))
      showErr('No optical PPG in this drop — these look like raw ECG files (' + summary + '). PpgDex needs a Polar Verity Sense “…_PPG.txt”. For chest-strap ECG, use ECGDex.');
    else if (skipped.some((s) => s.kind === 'spo2')) showErr('No PPG in this drop — set aside ' + summary + '. That looks like a pulse-oximeter SpO₂ file → load it in OxyDex.');
    else if (skipped.some((s) => s.kind === 'cgm')) showErr('No PPG in this drop — set aside ' + summary + '. That looks like a CGM glucose file → load it in GlucoDex.');
    else showErr('No PPG file in this drop — set aside ' + summary + '. PpgDex reads a Polar Verity Sense “…_PPG.txt” optical waveform (Phone timestamp;sensor ns;ch0;ch1;ch2;ambient).');
  }

  // ════════════════════════════════════════════════════════════════════════
  //  RENDER one session
  // ════════════════════════════════════════════════════════════════════════
  /* The page of one session, as parts that are drawn in this order. The first part opens the page. */
  function sessionParts(r) {
    return [
      () => drawTop(r),
      () => renderQuality(r),
      () => renderCharts(r),
      () => renderMorph(r),
      () => renderMotion(r),
      () => renderValidation(r),
      () => renderGanglior(r),
      () => renderTable(r),
      () => renderCrossNight()
    ];
  }
  let _drawn = 0;
  function renderSession(r) {
    _drawn++;
    for (const part of sessionParts(r)) part();
  }
  /* The same page with a paint between two parts. A newer drawing ends this one. */
  async function renderInTurns(r) {
    const mine = ++_drawn;
    for (const part of sessionParts(r)) {
      part();
      await new Promise((go) => setTimeout(go, 0));
      if (mine !== _drawn) return;
    }
  }
  function drawTop(r) {
    /* SITE-SCOPED BADGES (PPGDEX-SITE-WIRING §1). Must run BEFORE any render*, because every one of
       them resolves badges through evBadge → PpgRegistry.badgeForLabel, which now consults this.
       Until this line existed, `idForSite` had no caller at all: the O2Ring finger downgrade was
       written, gated by the suite, and reached zero rendered badges — every morphology metric drew
       the WRIST grade whatever the site. */
    applyDeclaredSite(r);
    if (window.PpgRegistry && PpgRegistry.setActiveSite) PpgRegistry.setActiveSite(r.site, r.siteSource);
    $('scopeSection').style.display = 'block';
    if (!SCOPE) {
      SCOPE = new UI.PPGScope($('ppgCanvas'), $('ppgMini'));
      SCOPE.onView = updateScopeReadout;
      SCOPE.onPick = (sec) => window.PPGNight && window.PPGNight.setTime(sec, true);
    }
    SCOPE.setData(r);
    updateScopeReadout(SCOPE.view, r.fs, r.n, SCOPE._secAt.bind(SCOPE));

    if (window.PPGProfile) window.PPGProfile.render(r);
    renderDeviceLine(r);
    renderContext(r);
    renderKPI(r);
    renderSwitcher();

    document.body.classList.add('has-data');
    // The mark follows each session that the page holds, not only the one on the screen.
    document.body.dataset.source = [r, ...Object.values(allSessions)].some((q) => /^Polar_Sense_synthetic_/.test(q.fname || '')) ? 'synthetic' : '';
    if (window.PPGNight) window.PPGNight.render(SCOPE, r);
    $('exportBar').classList.add('show');
    $('sidebarDataCard').style.display = 'block';
    /* #9465 defect 2 — this printed `Wrist PPG` for every non-Muse recording, so an O2Ring FINGER
       file read as a wrist here and a DECLARED ankle read as a wrist too. It now follows the same
       fields as the device line, through the same helper. */
    const _sbId = DSP.deviceIdentity(r);
    $('sidebarDataInfo').innerHTML =
      _pgesc(_sbId.siteLabel ? _sbId.siteLabel + ' PPG' : 'PPG · site unknown') +
      ' · ' +
      r.fs +
      ' Hz<br>' +
      r.nPulses.toLocaleString() +
      ' pulses · ' +
      // #18394 — a refused or absent rate prints a dash, never "null bpm" (§∅).
      (Number.isFinite(r.dispHr) ? evBadge('Pulse HR') + r.dispHr + ' bpm · ' : 'pulse rate — · ') +
      // At a tier edge the length rounds DOWN, so a record under 90 min never reads "1.5 h" beside the tier `short`.
      (window.PPGProfile.settleCut(r)
        ? window.PPGProfile.durText(r)
        : r.durSec >= 3600
          ? window.PPGProfile.hoursText(r.durSec)
          : window.PPGProfile.minOf(r.durSec, +(r.durSec / 60).toFixed(1)).toFixed(1) + ' min') +
      '<br>' +
      (r.hrvRefusal === 'no-pulse-contact'
        ? 'not analyzable — no pulse contact on the sensor'
        : pctAbsent(r.analyzablePct)
          ? 'analyzable not scored — no beats detected'
          : evBadge('% Analyzable') + r.analyzablePct + window.PPGProfile.withBeatCount('% analyzable', r));
  }

  function updateScopeReadout(view, fs, N, secAt) {
    // The times go through the scope's own `_secAt`, so the header and the axis read one clock.
    const s0 = secAt ? secAt(view.start) : view.start / fs,
      s1 = secAt ? secAt(view.start + view.span) : (view.start + view.span) / fs,
      span = s1 - s0;
    const r = activeKey ? allSessions[activeKey] : null;
    const base = r && Number.isFinite(r.t0Ms) ? r.t0Ms : null;
    const p2 = (x) => String(x).padStart(2, '0');
    const fmt = (s) => {
      if (base != null) {
        const d = new Date(base + s * 1000);
        return p2(d.getUTCHours()) + ':' + p2(d.getUTCMinutes()) + ':' + p2(d.getUTCSeconds());
      }
      const t = Math.floor(s);
      return Math.floor(t / 3600) + ':' + p2(Math.floor(t / 60) % 60) + ':' + p2(t % 60) + ' from the start';
    };
    const n = r && r.channelScores ? r.channelScores.length : null;
    const sensor = r && r.channel != null ? `, light sensor ${r.channel + 1}${n ? ' of ' + n : ''}` : '';
    $('scopeReadout').innerHTML =
      `<span><b>${fmt(s0)} to ${fmt(s1)}</b>${sensor}</span><span>${span < 60 ? span.toFixed(span < 8 ? 2 : 0) + ' s' : (span / 60).toFixed(1) + ' min'} shown</span><span>${(N / fs / 60).toFixed(1)} min analysed</span>`;
    for (const b of document.querySelectorAll('.scope-tools [data-span]')) b.setAttribute('aria-pressed', String(Math.abs(Number(b.dataset.span) - span) < 0.05 * span));
    if (window.PPGNight) window.PPGNight.scopeMoved(SCOPE);
  }

  /* ∅ — AN ABSENT METRIC IS UNGRADED, NOT THE WORST GRADE. Both helpers answer a band from a number
     only, and `null >= 50` / `null < 40` are BOTH false, so the metrics table drew a red FLAG pill
     beside a '—' value on every row whose metric had refused (`rMSSD`, `SDNN`, `Pulse rate` — the DSP
     nulls each of the three per arm). `pctCls` below already answers `neutral` for an absent share;
     these two follow it rather than inventing a second vocabulary. A measured value keeps its band. */
  /* `Number.isFinite`, NOT the global `isFinite`: `isFinite(null)` is TRUE (null coerces to 0), so the
     coercing form left `hrStat(null)` reading 'bad' — the pill changed
     colour and nothing else. This is why `pctAbsent` above spells the same idea as `v == null ||
     !isFinite(v)`: an absence has to be named, never coerced. */
  /* The band helper `sc` stood here. Its last caller was the flat 30 ms grade of the rMSSD, and that
     grade has no source (Tern #25157 section 3). */
  // The two 'bad' limits, 40 and 100, are also `PPGProfile.rateBad`; a test holds the pair together.
  const hrStat = (v) => (!Number.isFinite(v) ? 'neutral' : v < 40 ? 'bad' : v <= 90 ? 'ok' : v <= 100 ? 'warn' : 'bad');
  /* §∅ — AN UNMEASURED PERCENTAGE IS A DASH AND A NEUTRAL GRADE, NEVER "0 %" AND "bad".
     `ppgdex-dsp.js` publishes `cleanBeatPct` and `analyzablePct` as `null` when the detector placed no
     beats. Every band test below reads `v >= 90 ? 'ok' : … : 'bad'`, and `null >= 90` is false, so an
     absent beat population was graded as the worst possible record on eight separate readers. The em
     dash is the value PpgDex already uses for an absent number (the correction-rate readers), and
     `neutral` is the grade it already uses for one. */
  const pctAbsent = (v) => v == null || !isFinite(v);
  const pctTxt = (v) => (pctAbsent(v) ? '\u2014' : v + ' %');
  const pctCls = (v, ok, warn) => (pctAbsent(v) ? 'neutral' : v >= ok ? 'ok' : v >= warn ? 'warn' : 'bad');
  /* §∅ — THE MOTION GATE IS LOWER-IS-BETTER, SO `pctCls` ABOVE CANNOT GRADE IT: that helper
     reads `v >= ok`. A raw `v < 10 ? 'ok' : …` is worse than wrong on an absence, because
     `null < 10` is TRUE and every reader painted an unexamined gate the best possible green. */
  const pctClsDown = (v, ok, warn) => (pctAbsent(v) ? 'neutral' : v < ok ? 'ok' : v < warn ? 'warn' : 'bad');
  /* §∅ — A MEAN OVER AN EMPTY BEAT POPULATION IS NOT A MEAN OF ZERO. `ppgdex-dsp.js` published
     `meanSQI` as `sqi.length ? r2(mean(sqi)) : 0`, so a record on which the detector placed NO beats
     reached this layer as a MEASURED 0 — the worst value on the 0..1 scale — and the three readers
     below drew `Mean SQI 0` graded `bad`, on the same page where `% Analyzable` beside it already
     read `—` with "no beats detected". The DSP now answers with `null` plus `meanSQIReason`, and
     these guards stay as they are: they read the POPULATION that defines the mean, so a LEGACY export
     carrying the old 0 beside an empty `sqi` still draws the dash. A measured 0 (a record whose beats
     all scored zero) keeps its 0 and its grade. */
  const sqiAbsent = (r) => !r || !r.sqi || !r.sqi.length;
  const sqiTxt = (r) => (sqiAbsent(r) || !Number.isFinite(r.meanSQI) ? '\u2014' : r.meanSQI);
  const sqiCls = (r, ok, warn) => (sqiAbsent(r) || !Number.isFinite(r.meanSQI) ? 'neutral' : r.meanSQI >= ok ? 'ok' : r.meanSQI >= warn ? 'warn' : 'bad');
  /* ∅ — the session switcher interpolated `s.dispHr` and `s.rmssd` RAW, so a session carrying fewer
     than three intervals printed the literal string "null" mid-sentence ("rMSSD null") and one with
     no clean adjacent pair printed "null bpm". Both are this node's OWN per-arm refusals
     (`timeDomain` leaves them null), and the em dash is the value every neighbouring reader uses. */
  const numTxt = (v) => (Number.isFinite(v) ? v : '\u2014');

  /* ── OPTICAL SITE DECLARATION (PPGDEX-SITE-WIRING §2/§3) ─────────────────────────────────────
     The parser can only read the file LAYOUT, which names the DEVICE: 3 optical columns = a Verity
     Sense. A Verity is a strap and goes where the wearer puts it — on this deployment, the left
     ankle, while every export said `wrist`. Nothing in the waveform recovers that, so it is never
     guessed; the wearer declares it once and it sticks per device layout.

     Row 2026-11-15-ppgdex-site-declaration-shared-by-two-devices. The store held ONE bare site
     string for every non-finger layout, and the layout names a device CLASS, never a unit. So a
     second 3-column device inherited the first device's limb, and no second device could declare
     its own. The key now holds a MAP from a device SCOPE to a site, and a recording outside that
     map reads undeclared. One `localStorage` key still carries the whole store, which is what
     keeps `DexForget.eraseAll` able to erase it by name — a per-recording KEY would have slipped
     both that inventory and the suite's literal-key drift guard.

     The scope is the Polar `model_id` prefix when the name carries one, so every file of one strap
     shares its declaration. Any other name scopes to the file. A record with no name does not
     persist, exactly as private mode does not.

     A legacy bare-string value names no subject, so this reads it as absent rather than apply it to
     a recording it may not describe. The wearer re-declares once, and the undeclared grade is the
     honest `experimental` tier meanwhile.

     Scope note: a declaration is NOT applied retroactively to already-exported JSON — those keep
     the siteSource they were written with, which is the honest record of what was known at export
     time. */
  const SITE_DECL_KEY = 'ppgdex_site_declared';
  const SITE_CHOICES = [
    { v: 'wrist', l: 'Wrist' },
    { v: 'ankle', l: 'Ankle' },
    { v: 'upper-arm', l: 'Upper arm' },
    { v: 'forehead', l: 'Forehead' }
  ];
  /* The scope a declaration is stored against. `POLAR_<model>_<id>_` is the anchored shape
     `fnameStampMs` reads above, so two straps of one model stay distinct while one strap's files
     stay together. */
  function siteScope(r) {
    const f = r && r.fname;
    if (!f || typeof f !== 'string') return null;
    const m = f.match(/^(POLAR_[A-Z0-9]+_[A-Z0-9]+)_/i);
    return m ? m[1].toLowerCase() : f;
  }
  function siteDeclStore() {
    try {
      const raw = localStorage.getItem(SITE_DECL_KEY);
      if (!raw) return {};
      const o = JSON.parse(raw);
      return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
    } catch {
      return {};
    }
  }
  function declaredSite(r) {
    // The finger site is device-determined (a 1-column pleth IS an O2Ring ring) — nothing to
    // declare there. `!== 'finger'` rather than `=== 'wrist'` so a record already stamped 'ankle'
    // on a previous render still resolves its declaration instead of falling back to the default.
    if (!r || r.site === 'finger' || r.opticalDevice === 'Muse') return null;
    const scope = siteScope(r);
    if (!scope) return null;
    const v = siteDeclStore()[scope];
    return SITE_CHOICES.some((c) => c.v === v) ? v : null;
  }
  /* Stamp the declaration onto the RECORD, so the render path and the export cannot disagree about
     the site — buildNodeExport reads r.site / r.siteSource, and this is the single place either is
     allowed to become 'declared'. With no declaration stored this is a no-op, which is why the
     committed fixtures and the equiv gate are untouched by any of this. */
  function applyDeclaredSite(r) {
    const v = declaredSite(r);
    if (!v) return;
    r.site = v;
    r.siteSource = 'declared';
  }
  function setDeclaredSite(r, v) {
    const scope = siteScope(r);
    if (!scope) return;
    try {
      const store = siteDeclStore();
      if (v) store[scope] = v;
      else delete store[scope];
      if (Object.keys(store).length) localStorage.setItem(SITE_DECL_KEY, JSON.stringify(store));
      else localStorage.removeItem(SITE_DECL_KEY);
    } catch {
      /* private mode — the declaration simply does not persist */
    }
  }
  function siteControlHtml(r) {
    // Same `!== 'finger'` test as declaredSite: once a declaration has stamped r.site to 'ankle',
    // a `=== 'wrist'` gate here would make the control vanish and the choice unchangeable.
    if (r && r.opticalDevice === 'Muse')
      return '<div class="ctx-note">Optical site: forehead (Muse headband, 3 of its 4 optical channels). The pulse rate agrees with an arm sensor. The beat-to-beat spread reads high: on 7 recordings of one wearer, rMSSD read 1 to 18 % above a chest ECG over the same beats.</div>';
    if (!r || r.site === 'finger') return '';
    const cur = declaredSite(r);
    const opts = SITE_CHOICES.map((c) => `<option value="${c.v}"${cur === c.v ? ' selected' : ''}>${c.l}</option>`).join('');
    const warn = cur
      ? ''
      : ' <span class="dim">— until you say, pulse-wave morphology (notch, AI, pulse width) is graded <b>experimental</b>: a wrist tier rests on wrist literature, and nothing here confirms a wrist.</span>';
    return `<div class="ctx-note" id="siteDeclRow">Optical site:
      <select id="siteDecl" style="margin:0 6px"><option value=""${cur ? '' : ' selected'}>not declared</option>${opts}</select>${warn}</div>`;
  }

  /* ── THE DEVICE LINE (#9465 remedy 1, drawn under the card ruling of #9467) ───────────────────
     The device name used to live ONLY in the session switcher, and `renderSwitcher` hides itself
     for a single session — so a one-file drop named no device anywhere on the page. This line is
     above the hero and it draws for EVERY session, one or many.

     Every word comes from `DSP.deviceIdentity`, which is the one place this page asks who recorded
     a session. Nothing is re-derived here: a surface that re-derived the name is how the four
     surfaces of #9465 came to disagree in the first place.

     The ruling of #9467 decides what is drawn. The device and the site are facts this node attempts
     on a present input, so each draws whatever its state: the name, or `device unknown` with the
     reason the node could not name it. The file source is NOT APPLICABLE on the demo and the frame
     route, which carry no file at all, so nothing is drawn for it there. */
  /** A long explanation under a title. The reader opens it, and a print shows it open. */
  const fold = (title, html) => `<details class="how"><summary>${title}</summary><div>${html}</div></details>`;
  function renderDeviceLine(r) {
    const el = $('deviceLine');
    if (!el) return;
    const id = DSP.deviceIdentity(r);
    const part = (cls, text, why) => `<span class="dev-part ${cls}">${_pgesc(text)}${why ? `<span class="dim"> — ${_pgesc(why)}</span>` : ''}</span>`;
    const named = id.device || 'Unknown device';
    const place = ', sensor place: ' + (id.siteLabel || 'unknown');
    let html = part('dev-name', id.device || 'device unknown', id.deviceReason);
    html += part('dev-site', id.siteLabel || 'site unknown', id.siteReason);
    // not-applicable ⇒ no part at all, and no empty separator either.
    if (id.fileSourceState !== 'not-applicable') html += part('dev-file', id.fileSource, null);
    /* One short sentence stands open, and each part with its reason is in the fold-out (Kestrel #30876). */
    html = `<span class="dev-line">${_pgesc(named + place)}.</span>${fold('About the device and the file', html)}`;
    // The pleth answers this session because its raw file refused, so the line names the refusal.
    if (r.ringRawRefusal) html += part('dev-raw', 'pleth file used', 'the raw file refused: ' + r.ringRawRefusal.reason);
    el.innerHTML = html;
    el.style.display = 'block';
    /* The TAB title follows the same fields, so the window a reader keeps open agrees with the page
       (#9465 defect 3). The static `<title>` names no site, because the shell is served before any
       file reaches it and a site claim there is a claim about a recording nobody has dropped yet. */
    document.title = (id.device || 'device unknown') + (id.site ? ' · ' + id.site.replace(/-/g, ' ') : '') + ' — PpgDex';
  }

  /* The DSP label calls the rMSSD of a short record `valid`. The length is sufficient; the value can still
     read too high (board #31670 point 4). The words change here, because the DSP text is compute code. */
  const tierText = (r) =>
    String(r.tierMsg == null ? '' : r.tierMsg)
      .replace('rMSSD/pNN50/SD1/HF valid', 'long enough for rMSSD/pNN50/SD1/HF')
      .replace('full short-term suite valid', 'long enough for the full short-term suite');
  function renderContext(r) {
    const tierColor = { 'ultra-short': 'warn', short: 'ok', overnight: 'ok' }[r.tier] || 'neutral';
    let notes = '';
    if (r.tier === 'ultra-short')
      notes =
        '<div class="ctx-note">⚠ Ultra-short / spot recording — long enough for rMSSD, pNN50, SD1 &amp; pulse morphology; SDNN, LF, VLF need ≥5 min and are flagged. Pulse-wave indices (rise time, dicrotic notch, AI, perfusion) are robust at this length. ' +
        window.PPGProfile.rmssdPulseNote(r.rmssd) +
        '</div>';
    else if (r.tier === 'short')
      notes = '<div class="ctx-note">5-min standard window — long enough for the full short-term HRV suite (Task Force 1996). The overnight CVHR apnea screen needs ≥90 min.</div>';
    else if (r.tier === 'overnight')
      notes = '<div class="ctx-note">Overnight — per-epoch medians representative; CVHR apnea screen from the PPI bradycardia-rebound signature is unlocked at this length.</div>';
    $('ctxBanner').innerHTML = `<div class="ctx-main">
      <div><div class="ctx-mode">${{ ['ultra-short']: 'Spot / ultra-short', short: '5-min standard', overnight: 'Overnight' }[r.tier]} recording</div>
      <div class="ctx-why">${window.PPGProfile.durText(r)} · ${r.nPulses.toLocaleString()} pulses · ${r.fs} Hz · ${r.channel == null ? 'no reference channel' : 'ch' + r.channel + (r.channelReason ? ' (best SNR, refused by the vote)' : ' (best SNR)')} · ${r.epochs.length} × 5-min epoch${r.epochs.length === 1 ? '' : 's'}</div></div>
      <div class="ctx-conf ${tierColor}">${tierText(r)}</div></div>${notes}${siteControlHtml(r)}`;
    $('ctxBanner').style.display = 'flex';
    const sel = $('siteDecl');
    if (sel)
      sel.onchange = () => {
        setDeclaredSite(r, sel.value || null);
        renderSession(r); // re-render: the badges are what the declaration changes
      };
  }

  function renderKPI(r) {
    /* The bands are the ones `PpgDex Reference.html` publishes for this metric: >2 strong,
       0.5-2 weak, <0.5 very weak. They read 1 and 0.4 here, which is neither the guide's table nor
       any cited source — a cut point tuned down to fit a denominator that carried the detector's
       ~650,000-count zero-light pedestal, so a healthy Verity night graded "bad". The denominator is
       now referenced to that pedestal, so the number moves onto the published bands instead of the
       bands moving onto the number, and no new cut point is invented here. The table itself is
       `PPGProfile.perfusionBand`, which the hero chip and the morphology row read too. */
    const pb = window.PPGProfile.perfusionBand(r.perfusionIndex, r.site);
    const piCover = window.PPGProfile.perfCoverText(r);
    const piText = window.PPGProfile.perfAbsentText(r.perfusionIndex, r.perfusionIndexReason) || 'pulse part of the light';
    /* ONE RULE PER GRADE, held in `ppgdex-profile.js` and read here and on the hero: a record under
       5 min takes no grade (`gradeHold`), an SDNN over beats the page refused takes none (`sdnnGrade`),
       and a VO₂max from a session mean that may not stand in for a resting rate takes none. */
    const hold = window.PPGProfile.gradeHold(r);
    const rmG = window.PPGProfile.rmssdGrade(r, r.rmssd);
    const sdG = window.PPGProfile.sdnnGrade(r);
    const sdV = window.PPGProfile.sdnnShown(r);
    const hrvVerdictSub = r.hrvRefusal === 'no-pulse-contact' ? 'refused · no pulse contact' : r.hrvLowConfidence ? 'low confidence' : hold;
    // ANS Age REMOVED 2026-06-21 (external-review WP-A)
    const items = [
      /* The HRV Score tile is removed (owner ruling 2026-12-23, board #19919). The rMSSD tile below
         carries the one verdict of #18394: a refused record names the refusal. */
      {
        l: 'Pulse HR',
        n: 'Pulse rate',
        v: Number.isFinite(r.dispHr) ? r.dispHr + ' bpm' : '—',
        /* #19528 L3: a record with no beat prints the cause that the DSP names, not a bare dash.
           A refused record names the refusal (Tern #26204 A1). The rule is `PPGProfile.rateSub`. */
        sub: window.PPGProfile.rateSub(r),
        s: Number.isFinite(r.dispHr) ? hrStat(r.dispHr) : 'neutral'
      },
      {
        l: 'VO₂max Est',
        n: 'VO₂max estimate',
        v: r.vo2Personal && r.vo2adj != null ? r.vo2adj : '—',
        /* With no estimate the line names the absent input (Tern #26204 A2): `PPGProfile.vo2Sub`. */
        sub: window.PPGProfile.vo2Sub(r),
        /* NO COLOUR (Tern #26005): the limits 45 and 38 have no source and read no age and no sex. */
        s: 'neutral'
      },
      {
        l: 'rMSSD',
        v: Number.isFinite(r.rmssd) ? r.rmssd + ' ms' : '—',
        /* NO COLOUR FROM THE AGE VALUE (Tern #25157 section 3). `expRmssd` is a line that the app fitted,
           with no source, and the flat 30 ms limit has none either. The tile prints the value, and its
           sub-line is the text of the one rule `PPGProfile.rmssdGrade`; it grades nothing. */
        sub: hrvVerdictSub || rmG.text,
        s: 'neutral'
      },
      {
        l: 'SDNN',
        v: Number.isFinite(sdV) ? sdV + ' ms' : '—',
        sub: sdG.hold ? (sdG.basis && sdG.hold !== hold ? sdG.basis + ' · ' : '') + sdG.hold : sdG.basis || '≥50 good',
        s: sdG.hold ? 'neutral' : window.PPGProfile.sdnnBand(sdV)
      },
      { l: 'Perfusion Idx', n: 'Perfusion index', v: r.perfusionIndex == null ? '—' : r.perfusionIndex + ' %', sub: piText + (pb.why ? ' · ' + pb.why : '') + piCover, s: pb.sev },
      {
        l: 'Motion-rejected',
        n: 'Strong movement',
        v: pctTxt(r.motionRejectedPct),
        sub: r.motionRejectedPctReason ? 'the movement check did not run' : window.PPGProfile.withBeatCount('both movement sensors', r, 'examined'),
        s: pctClsDown(r.motionRejectedPct, 10, 30)
      }
    ];
    if (r.morph) {
      items.push({ l: 'Rise time', v: r.morph.riseTimeMs == null ? '—' : r.morph.riseTimeMs + ' ms', sub: 'start to top of the pulse', s: 'neutral' });
      /* §∅ — THREE STATES, NOT TWO. `dicroticNotchPresent` reads true for a measured notch, false
         for a template that resolved and holds none, and null when `delineate` refused to look. The
         old `? 'Present' : '—'` drew the second and the third the same way, so a finding and a
         refusal shared one tile. The refusal names its reason in the sub-line. */
      const _notch = r.morph.dicroticNotchPresent;
      items.push({
        l: 'Dicrotic notch',
        n: 'Second wave (notch)',
        v: _notch === true ? 'Present' : _notch === false ? 'Absent' : '—',
        sub:
          _notch == null
            ? 'not resolved — ' + (r.morph.dicroticNotchReason || 'no reason given')
            : r.morph.augmentationIndexPct != null
              ? 'augmentation index ' + r.morph.augmentationIndexPct + ' %'
              : _notch
                ? 'on the median pulse'
                : 'not found on the median pulse',
        s: _notch === true ? 'ok' : 'neutral'
      });
    }
    items.push(
      {
        l: '% Analyzable',
        n: 'Usable signal',
        v: pctTxt(r.analyzablePct),
        sub: r.hrvRefusal ? 'no pulse contact' : pctAbsent(r.cleanBeatPct) ? 'no beats detected' : window.PPGProfile.withBeatCount(r.cleanBeatPct + ' % clean pulses', r),
        s: pctCls(r.analyzablePct, 90, 75)
      },
      /* §∅ — `null < 5` is `true`, so an unmeasured correction rate graded 'ok' in this KPI and
         printed `null%`. ECGDex's twin already reads `r.correctionRate == null ? '—'` (ecgdex-app.js). */
      {
        l: 'Correction',
        n: 'Intervals corrected',
        v: r.correctionRate == null ? '—' : r.correctionRate + ' %',
        sub: r.correctionRate == null ? 'no intervals' : 'of the intervals between pulses',
        s: r.correctionRate == null ? 'neutral' : r.correctionRate < 5 ? 'ok' : r.correctionRate < 12 ? 'warn' : 'bad'
      },
      { l: 'Mean SQI', n: 'Mean signal score', v: sqiTxt(r), sub: sqiAbsent(r) ? 'no beats detected' : window.PPGProfile.withBeatCount('0 to 1, for each pulse', r), s: sqiCls(r, 0.7, 0.5) },
      { l: 'DFA α1', v: r.dfa1 == null ? '—' : r.dfa1, sub: 'app limit 0.9 to 1.2', s: r.dfa1 == null || hold || r.hrvLowConfidence ? 'neutral' : r.dfa1 >= 0.9 && r.dfa1 <= 1.2 ? 'ok' : 'warn' }
    );
    /* PPI SELF-VALIDATION — the PpgDex analogue of ECGDex's self-RR-vs-device-RR check.
       ECGDex can validate against firmware: the H10 writes its own RR and the app tabulates
       self-vs-device rMSSD/SDNN with a verdict. PpgDex has no such luxury — the Verity's `_PPI.txt`
       is often header-only and its `_HR.txt` all-zero, and the O2Ring publishes no intervals at all.
       So the second opinion has to be internal, and it already exists: every beat is timed TWICE,
       once at the pulse FOOT and once at the PEAK, each corrected independently. Their agreement is
       the only cross-check this sensor can offer, it was computed and exported all along
       (quality.ppiAgreementPct), and nothing rendered it — so a night where the two fiducials
       disagreed looked exactly like a night where they did not. */
    if (r.ppiAgreementPct != null)
      items.push({
        l: 'PPI fiducials',
        n: 'Start and top agree',
        v: r.ppiAgreementPct + ' %',
        /* #19528 L1 — the number is a ratio of two MEDIANS (foot intervals against peak intervals).
           It reads 99 when the peak moves 40 ms beat to beat, so it makes no claim about each beat. */
        sub:
          'agreement of the medians · ' +
          (r.ppiSpine ? 'the ' + (r.ppiSpine === 'foot' ? 'start' : r.ppiSpine === 'peak' ? 'top' : r.ppiSpine) + ' gives the timing' : 'start against top') +
          (r.ppiCorrFootPct != null && r.ppiCorrPeakPct != null ? ' · ' + 'corrected: start ' + r.ppiCorrFootPct + ' %, top ' + r.ppiCorrPeakPct + ' %' : ''),
        /* Thresholds mirror ECGDex's self-vs-device bands (within-a-few-% = good). Two fiducials on
           the SAME beats should agree far better than two devices do; anything under 90 % means the
           optical waveform is ambiguous enough that foot and peak found different beats. */
        s: r.ppiAgreementPct >= 97 ? 'ok' : r.ppiAgreementPct >= 90 ? 'warn' : 'bad'
      });
    /* CADENCE DOUBT (triage #22734) — the ACF that sizes the refractory permitted two rates in this
       share of its windows. Over half, the card says so in words. The rate keeps its value: the card
       names the doubt and does not refuse the number. */
    if (r.cadenceDoubtPct != null)
      items.push({
        l: 'Cadence doubt',
        n: 'Rate doubt',
        v: r.cadenceDoubtPct + ' %',
        sub: r.cadenceDoubtPct > 50 ? 'the rate can be two times the true one · ' + r.cadenceDoubtWindows + ' windows' : 'of ' + r.cadenceDoubtWindows + ' windows',
        s: r.cadenceDoubtPct > 50 ? 'warn' : 'ok'
      });
    if (r.ledAgreementPct != null)
      items.push({
        l: ledLabel(r) + ' agree',
        n: 'Light sensors agree',
        v: r.ledAgreementPct + ' %',
        sub: 'of the pulses that the app kept · ' + (r.ledAgree3of3Pct != null ? r.ledAgree3of3Pct + ' % with all three' : ledSub(r, 'optical bSQI')),
        s: r.ledAgreementPct >= 90 ? 'ok' : r.ledAgreementPct >= 75 ? 'warn' : 'bad'
      });
    $('kpiGrid').innerHTML = items
      .map((k) => `<div class="kpi ${k.s}"><div class="kpi-label">${k.n || k.l}${evBadge(k.l)}</div><div class="kpi-val ${k.s}">${k.v}</div><div class="kpi-sub">${k.sub}</div></div>`)
      .join('');
    $('kpiGrid').classList.add('show');
    $('slKPI').style.display = 'flex';
  }

  /* F2 — A CARD NAMES THE VOTERS IT COUNTED. `ledVoterCount` is the number of channels whose own
     detector placed a plausible cadence, and it travelled in the export while no card read it. So a
     two-voter session still read `3-LED agree` and `0% all-3 LEDs`, which claimed a third observer
     the vote never had. An absent count claims no number: the label drops to `LED`. */
  function ledLabel(r) {
    return r.ledVoterCount != null ? r.ledVoterCount + '-LED' : 'LED';
  }
  function ledSub(r, fallback) {
    if (r.ledVoterCount != null && r.ledVoterCount < 3) return r.ledVoterCount + ' of 3 LEDs voted, so no all-3 share exists';
    return fallback;
  }

  /* The shared table prints its scope texts and its closing text open, between the number cards. They go
     in fold-outs here, with no change of a word. The reasons of the empty cards stay open. */
  function foldTexts(box) {
    if (!box || !box.querySelector || !document.createElement) return;
    const put = (el, title) => {
      if (!el || !el.parentNode || !el.parentNode.insertBefore) return;
      const d = document.createElement('details'),
        s = document.createElement('summary');
      d.className = 'how';
      s.textContent = title;
      el.parentNode.insertBefore(d, el);
      d.appendChild(s);
      d.appendChild(el);
    };
    put(box.querySelector('.sq-scopes'), 'What each channel covers, and what it cannot measure');
    const notes = box.querySelectorAll('.q-note:not(.sq-notes):not(.sq-sc-none)');
    if (notes.length) put(notes[notes.length - 1], 'How to read these cards');
  }

  function renderQuality(r) {
    const m = r.motion;
    $('qualityCard').innerHTML = `<div class="card-h">How the signal score works</div>
    <div class="q-note">The signal score of a pulse is its likeness to the median pulse, lowered by <b>movement</b>. An interval more than 20 % off the median around it is corrected (Malik): ${MetricRegistry.badge('measured', 'Malik-corrected pulse intervals — a direct count over the detected pulses')}${r.nCorrected} of ${r.nPulses.toLocaleString()} corrected. ${m && m.hasData ? `Movement lowers the signal score. rMSSD and pNN50 use only pulses with a score of 0.5 or more. SDNN and the pulse rate do not use the score. Mean movement index ${m.meanMotionIndex != null ? evBadge('Mean motion idx') : ''}${m.meanMotionIndex != null ? m.meanMotionIndex : '— (no movement data)'}.` : '<b>No movement files are loaded</b>, so the movement check did not run. Add them to get it.'} The score is part of the <b>confidence</b> of each event.</div>
    ${r.ledSeries && r.ledSeries.length && UI.ledRibbon ? `<div class="mini-h" style="margin-top:14px">${evBadge('LED agreement')}Light sensors agree, for each 5 min <span class="mini-sub">${r.ledVoterCount != null ? r.ledVoterCount + ' sensors voted. ' : ''}Of all peaks, also those that the app left out. Green: all three, amber: two of three (kept), red: one (left out)${window.PPGNight.holes(r).length ? ', hatched: a gap with no pulse' : ''}. ${r.channel == null ? 'No reference sensor' : 'Reference: light sensor ' + (r.channel + 1)}</span></div>${UI.ledRibbon(r.ledSeries, { W: 680, H: 130, xfmt: UI.timeX(r.t0Ms, 60), end: window.PPGNight.totalSec(r) / 60, gaps: window.PPGNight.holes(r).map((g) => ({ a: g.a / 60, b: g.b / 60 })) })}<div class="q-note" style="margin-top:4px">The Polar Sense has 3 light sensors. A pulse is kept only when <b>${r.ledVoterCount != null ? 'at least 2 of ' + r.ledVoterCount : 'at least 2'}</b> of them place its top within ±50 ms. ${window.PPGProfile.droppedPeaksText(r)} Low agreement often goes with movement or a weak pulse.</div>` : ''}`;
    const _sq = _sqObject(r);
    _sqSet('sqTableCard', UI.sqTable(_sq.sq, _sq.why));
    // A table that was not drawn gives its reason in the one text of the card, so that text stays open.
    if (_sq.sq && _sq.sq.channels) foldTexts($('sqTableCard'));
    $('qualitySection').style.display = 'block';
  }

  /* THE SIGNAL-QUALITY TABLE (SIGNAL-QUALITY-TABLE-2026-11-14 §7.4). `_sqObject` prefers the object
     the analysis already carries, and otherwise builds one here. The §3d drift panels stay out: this
     node holds no drift profile, so that card would state one node-wide absence on every load. */
  function _sqObject(r) {
    if (r && r.signalQuality) return { sq: r.signalQuality, why: null };
    if (!(window.PPGDSP && typeof PPGDSP.buildNodeExport === 'function')) return { sq: null, why: 'this build publishes no PPGDSP.buildNodeExport, so the table has no object to read' };
    try {
      /* `rich: true` IS LOAD-BEARING. `out.signalQuality` sits inside the `if (opts.rich)` branch of
         ppgdex-dsp.js, so a call without it returns an export with no table in it and this card
         prints an absence that the node did not have. This call is LOCAL to the card: the app's own
         export path still calls buildNodeExport WITHOUT opts.rich, so the Ganglior stream the user
         downloads does not move a byte. */
      const ex = PPGDSP.buildNodeExport(r, { kernel: window.DexKernel || null, rich: true });
      if (ex && ex.signalQuality) return { sq: ex.signalQuality, why: null };
      return { sq: null, why: 'the rich node export built with no signalQuality object inside it' };
    } catch (e) {
      return { sq: null, why: 'the node export threw while this card was built: ' + ((e && e.message) || String(e)) };
    }
  }

  /* The ONE sink for the table card, which is why this statement carries an entry in the
     xss-sink-gate ALLOW table: the builder assembles markup, so no identifier can be escaped here. */
  function _sqSet(id, html) {
    const el = $(id);
    if (el) el.innerHTML = html;
  }

  /** A line stops at each hole of the recording: an empty point goes between the two points beside the hole.
      `more` holds other stretches, in seconds of the file, where this line must also stop. */
  function holesCut(pts, r, more) {
    const cuts = (window.PPGNight ? window.PPGNight.holes(r) : []).concat(more || []);
    const add = [];
    for (const h of cuts) {
      /* A point stands at the start of its window. So the line crosses the hole from the last point at or
         before the start of the hole to the point after it, when both have a value (Tern #31091). */
      const at = h.a / 60,
        before = pts.reduce((q, p) => (p.x <= at && (!q || p.x > q.x) ? p : q), null),
        after = pts.reduce((q, p) => (p.x > at && (!q || p.x < q.x) ? p : q), null);
      if (before && after && Number.isFinite(before.y) && Number.isFinite(after.y)) add.push({ x: (before.x + after.x) / 2, y: null });
    }
    return add.length ? pts.concat(add).sort((p, q) => p.x - q.x) : pts;
  }

  /* THE SECOND TIMING (`hrv.timingCompare`): the rows and the words, for the card and for All Numbers.
     It is a comparison, and a finger record alone has it. Rule 6 reads the pulse and no ECG, so its text
     names all three causes that it cannot tell apart. */
  function secondTiming(tc) {
    const none = {
      'no-pulse-contact': 'the sensor has no pulse contact',
      'clock-seam': 'the clock of the record has a jump',
      'fewer-than-6-windows': 'the record has ' + tc.windowsFull + ' full window' + (tc.windowsFull === 1 ? '' : 's') + ' of 5 min, and 6 are necessary',
      'few-pairs': 'fewer than 6 windows of 5 min have 100 pairs of intervals',
      'pulse-too-fast': 'the pulse is too fast for this method. Fewer than 6 windows of 5 min have a median interval of 700 ms or more',
      'intervals-vary-too-much': 'an irregular rhythm, a noisy pulse or large natural changes'
    };
    const few = tc.windows == null ? 0 : tc.windowsFull - tc.windows - tc.windowsFastPulse;
    const used =
      tc.windows == null
        ? ''
        : tc.windows +
          ' of ' +
          tc.windowsFull +
          ' windows used' +
          (tc.windowsFastPulse ? ', ' + tc.windowsFastPulse + ' had a fast pulse' : '') +
          (few ? ', ' + few + ' had fewer than 100 pairs' : '');
    const no = tc.reason ? 'No second value: ' + (Object.hasOwn(none, tc.reason) ? none[tc.reason] : tc.reason) + '.' : '';
    // The last part of a row is its note in All Numbers. A dash always has its reason there.
    const note = no || 'not tested on a ring';
    return {
      none: no,
      used,
      rows: [
        ['rMSSD from the whole pulse shape', tc.rmssdAligned, 'ms', note],
        ['rMSSD from the pulse ' + (tc.spine === 'peak' ? 'peak' : 'foot') + ', same beats', tc.rmssdSpine, 'ms', note],
        ['5 min windows used', tc.windows, '', used || note]
      ]
    };
  }
  function renderSecondTiming(r) {
    const tc = r.timingCompare;
    $('secondTimingCard').style.display = tc ? 'block' : 'none';
    if (!tc) {
      $('secondTimingBody').innerHTML = '';
      return;
    }
    const v = secondTiming(tc);
    const note = (s) => `<div class="q-note">${_pgesc(s)}</div>`;
    $('secondTimingBody').innerHTML =
      note('This is a comparison. The main rMSSD of this page does not use it.') +
      (v.none
        ? note(v.none + (v.used ? ' ' + v.used + '.' : ''))
        : `<table class="data-table"><tbody>${v.rows.map(([m, x, u]) => `<tr><td class="fmt-m">${evBadge(m)}${_pgesc(m)}</td><td class="mono">${_pgesc(x)}</td><td class="dim">${_pgesc(u)}</td></tr>`).join('')}</tbody></table>` +
          note(v.used + '. Both values read the same beats. The main rMSSD reads the whole record, so it can differ from each of them.')) +
      note('Tested on older adults in quiet sleep, with a wired finger sensor. Not tested on a ring.') +
      note('The test left out minutes with breathing events and persons with an irregular rhythm. This page cannot see breathing events, and it reads the rhythm from the pulse only.') +
      note('The test speaks for the median person. It is no promise for one person.');
  }

  function renderCharts(r) {
    renderSecondTiming(r);
    // A hole breaks the line: `gapBeforeRuns` keeps the mark of a dropped gap interval (Tern #23058).
    const tach = UI.tachoPoints(r.nn, r.tt, r.gapBeforeRuns, 1600);
    $('tachoBody').innerHTML =
      tach.filter((p) => Number.isFinite(p.y)).length > 2
        ? UI.lineChart(tach, UI.COLORS.teal, { W: 680, H: 250, med: r.meanRR, xfmt: UI.timeX(r.t0Ms, 60), yfmt: (y) => y.toFixed(0) + ' ms', night: true, label: 'Intervals between pulses' })
        : `<div class="q-note" style="padding:24px 8px;text-align:center">Too few pulse intervals to plot a tachogram.</div>`;
    /* ∅ — AN ABSENT POINCARE AXIS IS NAMED, NEVER "null ms" AND NEVER A MEASURED 0 ms².
       `poincare()` in ppgdex-dsp.js refuses under 3 intervals and nulls sd1, sd2, sd1sd2 and ellArea
       TOGETHER. This line interpolated all four raw, so the refusal reached the reader as
       "SD1 null ms", and `(r.ellArea || 0)` turned the fourth into "area 0 ms²" — a collapsed
       ellipse stated as a measurement, which is the shape §∅ asks a reviewer to read as a bug. Row
       2026-11-08-ppgdex-poincare-line-prints-null-and-an-absent-area-as-zero owns the defect.
       The reason stays THIS layer's own: the app names the interval count only when the count is what
       refused, and otherwise states the pair is absent without borrowing the DSP's reason. */
    const pcDash = '<span class="dim">—</span>';
    const pcOk = (v) => v != null && isFinite(v);
    const pcv = (v) => (pcOk(v) ? `<b>${v}</b>` : pcDash);
    const pcArea = r.ellArea == null || !isFinite(r.ellArea) ? pcDash : `<b>${r.ellArea.toLocaleString()}</b>`;
    const pcNN = (r.poincareNN || r.nn || []).filter((v) => v != null);
    $('poincareBody').innerHTML = UI.poincare(r.poincareNN || r.nn, r.sd1, r.sd2);
    $('poincareStats').innerHTML =
      `${evBadge('SD1')}SD1 ${pcv(r.sd1)} ms · ${evBadge('SD2')}SD2 ${pcv(r.sd2)} ms · ${evBadge('SD1/SD2')}SD1/SD2 ${pcv(r.sd1sd2)} · ${evBadge('Ellipse area')}area ${pcArea} ms²` +
      (pcOk(r.sd1) && pcOk(r.sd2) ? '' : ` <span class="dim">· no Poincaré pair${pcNN.length < 3 ? ` — ${pcNN.length} pulse interval${pcNN.length === 1 ? '' : 's'}` : ''}</span>`);
    if (r.epochs.length >= 3) {
      // Two rows more than one epoch apart break the line: an epoch in a hole has no row (Tern #23058).
      const rmPts = holesCut(UI.epochPoints(r.epochs, 'rmssd', r.epochSec), r),
        hrPts = holesCut(UI.epochPoints(r.epochs, 'hr', r.epochSec), r);
      $('trendBody').innerHTML =
        `<div><div class="mini-h">${evBadge('rMSSD')}rMSSD of each 5 min window <span class="mini-sub">dashed line: whole recording, ${numTxt(r.rmssd)} ms</span></div>` +
        UI.lineChart(rmPts, UI.COLORS.teal, { W: 680, H: 150, med: r.rmssd, xfmt: UI.timeX(r.t0Ms, 60), yfmt: (y) => y.toFixed(0) + ' ms', night: true, label: 'rMSSD of each 5 min window' }) +
        `<div class="q-note">${window.PPGProfile.rmssdPulseNote((r.epochs.find((e) => Number.isFinite(e.rmssd)) || {}).rmssd)}</div></div><div><div class="mini-h">${evBadge('Pulse HR')}Pulse rate of each 5 min window <span class="mini-sub">dashed line: ${r.dispHrEpochs != null ? 'median of the windows' : 'whole recording'}, ${numTxt(r.dispHr)} bpm</span></div>` +
        UI.lineChart(hrPts, UI.COLORS.teal, { W: 680, H: 150, med: r.dispHr, xfmt: UI.timeX(r.t0Ms, 60), yfmt: (y) => y.toFixed(0) + ' bpm', night: true, label: 'Pulse rate of each 5 min window' }) +
        '</div>';
      $('trendCard').style.display = 'block';
    } else $('trendCard').style.display = 'none';
    $('chartsSection').style.display = 'block';
    // chart card with no inner metric label gets the disc on its title (PPI tachogram)
    (function () {
      if (typeof evBadge !== 'function') return;
      const b = document.getElementById('tachoBody');
      if (!b) return;
      const c = b.closest('.card');
      const h = c && c.querySelector('.card-h');
      if (h && !h.querySelector('.ev')) {
        const d = evBadge('Mean PPI');
        if (d) h.insertAdjacentHTML('afterbegin', d + ' ');
      }
    })();
  }

  function renderMorph(r) {
    const m = r.morph;
    if (!m) {
      $('morphSection').style.display = 'none';
      return;
    }
    const d = m.delin;
    if (d && d.valid && m.medianBeat) {
      $('medianBeatBody').innerHTML = UI.medianPulseChart(m.medianBeat, d);
      $('medianBeatStats').innerHTML =
        `Median of <b>${m.medianBeat.nUsed}</b> clean pulses · ${d.riseTimeMs == null ? 'rise time —' : evBadge('Rise time') + 'rise time <b>' + d.riseTimeMs + '</b> ms'} · ${d.dicroticNotchPresent ? 'second wave <b>present</b>' : 'second wave <b>absent</b>'}${d.augmentationIndexPct != null ? ` · ${evBadge('Augmentation index')}augmentation index <b>${d.augmentationIndexPct} %</b>` : ''}`;
    } else {
      $('medianBeatBody').innerHTML = `<div class="q-note" style="padding:24px 8px;text-align:center">Too few clean pulses for a median pulse.</div>`;
      $('medianBeatStats').innerHTML = '';
    }
    const noWave = m.dicroticNotchPresent === false ? 'No second wave' : 'No value';
    /* The cards of the page hold the rise time, the pulse width and the perfusion index. */
    const rows = [
      ['SDPPG b/a', m.sdppgBA, '', 'Second curve of the pulse (Takazawa)'],
      ['Aging index', m.sdppgAGI, '', 'Second curve of the pulse: (b − c − d − e) ÷ a'],
      [
        'Dicrotic notch',
        m.dicroticNotchPresent === true ? 'present' : m.dicroticNotchPresent === false ? 'absent' : '—',
        '',
        m.dicroticNotchPresent == null ? 'Not resolved: ' + (m.dicroticNotchReason || 'no reason given') : m.dicroticNotchPresent ? 'Found on the fall of the pulse' : 'Not found on the median pulse',
        'Second wave (notch)'
      ],
      ['Notch time', m.notchTimeMs, 'ms', m.notchTimeMs == null ? noWave : 'Start of the pulse to the second wave'],
      ['Augmentation index', m.augmentationIndexPct, '%', m.augmentationIndexPct == null ? noWave : 'Height of the second wave against the top'],
      ['Reflection index', m.reflectionIndex, '', m.reflectionIndex == null ? noWave : 'Second top divided by the first top']
    ];
    $('morphMetrics').innerHTML = rows
      .map(
        ([l, v, u, d2, name]) =>
          `<div class="morph-row"><div class="mr-l">${typeof evBadge === 'function' ? evBadge(l) : ''}${name || l}</div><div class="mr-v">${v == null ? '<span class="dim">—</span>' : String(v).replace(/^-/, '−') + (u ? ' ' + u : '')}</div><div class="mr-d">${d2}</div></div>`
      )
      .join('');
    // per-window AI / PI drift
    /* The floor counts rows WITH A VALUE (Tern #22992). On the clock loop a window with no value keeps
       a row with nulls, so the chart can break there, and a row count would let three empty rows in. */
    const _pwMeasured = m.perWindow ? m.perWindow.filter((w) => Number.isFinite(w.ai) || Number.isFinite(w.pi)).length : 0;
    if (m.perWindow && _pwMeasured >= 3) {
      /* ∅ EVERY WINDOW GOES TO THE CHART, WITH ITS NULL (Tern batch 72 A3). A filter here removed each
         refused window first, so `lineChart` never saw the hole and ruled one line across it.
         `lineChart` breaks the path at a non-finite point. The three-point floor counts measured
         windows only. */
      /* `tMin` of a window counts from the first analysed sample. The holes and the clock count from the start
         of the file, so the start of the analysed part goes on each window (Kestrel #31006). */
      const startMin = r.relSec && r.relSec.length ? r.relSec[0] / 60 : 0;
      const aiPts = holesCut(
        m.perWindow.map((w) => ({ x: startMin + w.tMin, y: w.ai != null ? w.ai : null })),
        r
      );
      const piPts = holesCut(
        /* A window with fewer than four clean pulses is mostly a part of a gap, and its index is the light of
           the gap. The analysis names that window, so the line takes no point there (Kestrel #30876). */
        m.perWindow.map((w) => ({ x: startMin + w.tMin, y: w.pi != null && w.reason !== 'under-four-clean-pulses' ? w.pi : null })),
        r,
        r.perfusionLeftOut
      );
      const nMeasured = (pts) => pts.filter((p) => Number.isFinite(p.y)).length;
      let html = '';
      if (nMeasured(aiPts) >= 3)
        html +=
          `<div class="mini-h">${evBadge('Augmentation index')}Augmentation index through the night</div>` +
          UI.lineChart(aiPts, UI.COLORS.amber, { W: 680, H: 140, xfmt: UI.timeX(r.t0Ms, 60), yfmt: (y) => y.toFixed(0) + ' %', night: true, label: 'Augmentation index through the night' });
      if (nMeasured(piPts) >= 3)
        html +=
          `<div class="mini-h" style="margin-top:10px">${evBadge('Perfusion index')}Perfusion index through the night <span class="mini-sub">pulse part of the light</span></div>` +
          UI.lineChart(piPts, UI.COLORS.blue, { W: 680, H: 140, xfmt: UI.timeX(r.t0Ms, 60), yfmt: (y) => y.toFixed(2) + ' %', night: true, label: 'Perfusion index through the night' });
      $('morphTrendBody').innerHTML = html;
      $('morphTrendCard').style.display = html ? 'block' : 'none';
    } else if (m.perWindowReason === 'implausible-span') {
      // The windows were refused, so the card says why instead of hiding (Tern #23026).
      $('morphTrendBody').innerHTML = '<div class="q-note">No chart through the night: the record clock spans more than 48 h, the limit for one record, so the clock jumped.</div>';
      $('morphTrendCard').style.display = 'block';
    } else $('morphTrendCard').style.display = 'none';
    $('morphSection').style.display = 'block';
  }

  function renderMotion(r) {
    const m = r.motion;
    if (!m || !m.hasData) {
      $('motionCard').innerHTML =
        `<div class="q-note" style="padding:20px 8px">No movement files are loaded. Add the matching <code>*_ACC.txt</code> and <code>*_GYRO.txt</code> of this session, and the app can find the pulses with strong movement.</div>`;
      $('motionSection').style.display = 'block';
      return;
    }
    /* The chart draws one point for each stride of the movement grid, so a short movement can fall between two points. */
    const stepSec = m.series && m.series.length > 1 ? Math.round((m.series[1].x - m.series[0].x) * 60) : null;
    const stepText = stepSec > 1 ? `<div class="q-note">One point for each ${stepSec} s. Short movements can be absent.</div>` : '';
    const ribbon =
      m.series && m.series.length > 2
        ? UI.lineChart(
            m.series.map((p) => ({ x: p.x, y: p.y })),
            UI.COLORS.purple,
            { W: 680, H: 150, ymn: 0, ymx: 1, xfmt: UI.timeX(r.t0Ms, 60), yfmt: (y) => y.toFixed(1), med: 0.5, night: true, label: 'Movement index' }
          )
        : '<div class="q-note" style="text-align:center;padding:16px">no movement index</div>';
    $('motionCard').innerHTML = `
    <div class="q-grid">
      <div class="q-stat">${evBadge('Mean motion idx')}<div class="q-val ${pctClsDown(m.meanMotionIndex, 0.2, 0.5)}">${m.meanMotionIndex != null ? m.meanMotionIndex : '—'}</div><div class="q-lbl">Mean movement index</div><div class="q-sub">${m.meanMotionIndexReason ? 'no movement data' : '0 still, 1 moving'}</div></div>
      <div class="q-stat"><div class="q-val neutral">${m.accFs ? m.accFs + ' Hz' : '—'}</div><div class="q-lbl">Movement sensor${evBadge('ACC Hz')}</div><div class="q-sub">${m.nAcc != null ? m.nAcc.toLocaleString() + ' samples' : 'no movement sensor file'}</div></div>
      <div class="q-stat"><div class="q-val neutral">${m.gyroFs ? m.gyroFs + ' Hz' : '—'}</div><div class="q-lbl">Turn sensor${evBadge('GYRO Hz')}</div><div class="q-sub">${m.nGyro != null ? m.nGyro.toLocaleString() + ' samples' : 'no turn sensor file'}</div></div>
    </div>
    <div class="mini-h" style="margin-top:6px">${evBadge('Mean motion idx')}Movement index through the night <span class="mini-sub">from the movement and turn sensors, dashed line: limit of 0.5</span></div>
    ${ribbon}${stepText}
    <div class="q-note">Bands on the pulse wave mark the stretches with much movement. Movement lowers the signal score. rMSSD and pNN50 use only pulses with a score of 0.5 or more. SDNN and the pulse rate do not use the score. Movement also lowers the <b>confidence</b> of the events. A long stretch gives an event of its own, "Strong movement".</div>
    ${(() => {
      if (!m.postureAtSec && !m.hasMag && !(r.epochs && r.epochs.some((e) => e.position && e.position !== 'unknown'))) return '';
      const chip = (p, pct, interf) =>
        `<span style="display:inline-flex;gap:6px;align-items:center;padding:3px 10px;border:1px solid var(--line,#22303a);border-radius:999px;font-size:12px;margin:4px 6px 0 0;${interf ? 'opacity:.6' : ''}">${p}<b style="color:var(--teal,#3DE0D0)">${pct}%</b></span>`;
      const rows =
        UI.limbShares(r.epochs)
          .map((x) => chip(x.label, x.pct, !x.determined))
          .join('') || '<span class="dim">too little data (under 30 s for each window)</span>';
      /* ∅ THE THREE COUNTS AND THE BASELINE REPORT THEIR OWN ABSENCE. `ppgdex-dsp.js` published
         `nAcc`, `nGyro` and `nMag` as 0 for a stream the session never carried, and a 0 G baseline
         for a magnetometer whose samples all read non-finite. Both now arrive as null, so this
         card names the absence instead of printing a measured zero.
         ∅ A null here is `hasMag` with NO examinable epoch (`ppgdex-dsp.js` keys the percentage
         on `magKnown.length`), so printing 0 claimed the cleanest possible field on a gate that
         never ran. Report the absence and name it. */
      const magIntTxt = r.magInterferencePct != null ? `in <b>${r.magInterferencePct} %</b> of the windows` : '<b>—</b>, no window has enough samples to examine';
      const mag = m.hasMag
        ? `<div class="q-note" style="margin-top:8px"><b>Magnetic sensor</b> ${m.nMag != null ? m.nMag.toLocaleString() : '—'} samples at ${m.magFs || '—'} Hz · field strength ${m.magBaseG != null ? m.magBaseG : '—'} G · reference heading ${m.refHeadingDeg != null ? m.refHeadingDeg + '°' : '—'} <span class="dim">(relative)</span>. The heading is that of the sensor, and it shows no side of the body. Magnetic interference: ${magIntTxt}. It does <b>not</b> change the signal score. <span class="dim">The sensor sees the field of the Earth. It cannot see a pulse.</span></div>`
        : `<div class="q-note dim" style="margin-top:8px">No <code>*_MAGN.txt</code> file for this session, so there is no heading and no check for magnetic interference. Add that file to get both.</div>`;
      return `<div class="mini-h" style="margin-top:12px">${typeof evBadge === 'function' ? evBadge('Limb position') : ''}Sensor position <span class="mini-sub">from gravity${m.hasMag ? ' and the magnetic heading' : ''}, share of the 5 min windows</span></div><div style="display:flex;flex-wrap:wrap">${rows}</div><div class="q-note" style="margin-top:8px">These rows say how the sensor lies on the arm. An arm turns on its own, so they show no body position.</div>${mag}`;
    })()}`;
    $('motionSection').style.display = 'block';
  }

  /* ── DETECTOR STABILITY vs AVERAGING TIME ────────────────────────────────────────────────────────
     The method is borrowed from clock metrology and the application is not self-evident, so this block
     EXPLAINS ITSELF rather than printing a slope and a noise name. Someone meeting "Allan deviation"
     on an HRV screen for the first time needs three things in this order: what is being compared, why
     that comparison is legitimate, and what the number licenses them to conclude. A bare "−1.00
     white/flicker-phase" satisfies none of them and would read as jargon decorating a guess. */
  /* ── THE DEVICE'S OWN BEATS AS A REFEREE FOR OURS (owner order 2026-10-04) ──────────────────────
     Three numbers, three KINDS, and the labels carry the difference because a reader who takes the lag
     for an error will conclude the detector is broken. The ring's `156` rows are its own beat
     detections (Wren: 304/304 PLETHA `156`s carry `beat=1`, three nights, 48–53/min vs PR 48–60), and
     the marker records the firmware's DETECTION instant — so the lag is a DEVICE PROPERTY, ~184–200 ms
     measured, and the AGREEMENT is its dispersion. Badged through `evBadge` like every other surfaced
     number (§🎫), from the `beatLatency` / `beatLatencyMad` / `beatPpiDelta` registry rows.
     ⚠️ SAME SENSOR, SAME STREAM (`R5-HR-TRIPLET-REFERENCE` §4) — a second ESTIMATOR, not a second
     sensor, so the card says so rather than letting a reader infer device independence. */
  function deviceBeatBlock(b) {
    /* ⚠️ `evBadge(...)` IS CALLED LITERALLY IN EACH TILE, not through a local alias. The
       badge-by-construction gate reads this file's TEXT and its `BADGED` regex recognises
       `evBadge(` / `metricValue(` / `MetricRegistry.badge(` only — a local `const ev = evBadge`
       renders an identical badge and still reads as a BARE TILE. The test's own comment records a
       previous author hitting exactly this, and my first version hit it again: 4 bare value tiles. */
    if (!b) return '';
    if (!b.ok) {
      // ∅ A refusal states which floor was not met. No number is shown, because none was measured.
      const why =
        b.reason === 'no-series'
          ? 'this recording carries no device beat markers (a wrist layout, or a stream without them)'
          : b.reason === 'under-min-pairs'
            ? `only ${b.matched} beat pair(s) against a floor of ${b.minPairs} — a median over fewer is not a measurement`
            : b.reason;
      return `<div class="q-note" style="margin-top:14px"><b>Device beat referee</b> <span class="dim">— not measured: ${why}.</span></div>`;
    }
    const madOk = b.madWithinOneSample === true,
      ppiOk = b.ppiDeltaWithinOneSample === true;
    return `<div class="q-note" style="margin-top:14px">
      <div style="font-weight:700;margin-bottom:4px">Device beat referee <span class="dim" style="font-weight:400"> · the ring's own <code>156</code> beat markers vs our detected feet</span></div>
      <div class="q-grid" style="margin:8px 0">
        <div class="q-stat"><div class="q-val neutral">${b.latencyMedianMs}</div><div class="q-lbl">lag ms${typeof evBadge === 'function' ? evBadge('Device beat lag') : ''}</div><div class="q-sub">firmware detection latency — a device property, not an error</div></div>
        <div class="q-stat"><div class="q-val ${madOk ? 'ok' : 'warn'}">${b.latencyMadMs}</div><div class="q-lbl">lag MAD ms${typeof evBadge === 'function' ? evBadge('Beat lag MAD') : ''}</div><div class="q-sub">${madOk ? 'inside' : 'OUTSIDE'} one ADC sample (${b.sampleMs} ms)</div></div>
        <div class="q-stat"><div class="q-val ${ppiOk ? 'ok' : 'warn'}">${b.ppiDeltaMedianMs}</div><div class="q-lbl">PPI &Delta; ms${typeof evBadge === 'function' ? evBadge('Beat PPI Δ') : ''}</div><div class="q-sub">latency-invariant; the ECGDex-comparable one</div></div>
        <div class="q-stat"><div class="q-val neutral">${b.matched}</div><div class="q-lbl">paired${typeof evBadge === 'function' ? evBadge('Beat PPI Δ') : ''}</div><div class="q-sub">${b.unmatchedSelf} ours / ${b.unmatchedDevice} device unmatched</div></div>
      </div>
      <span class="dim">Lag spread across deciles ${b.latencySpreadMs == null ? '—' : b.latencySpreadMs + ' ms'}. SAME sensor, SAME stream: a second estimator, not a second sensor, so this validates our detector's timing and is not evidence of device independence.</span>${fold('Why the lag spread is shown', 'It is published rather than averaged away, because a pairing that decays with beat index leaves the whole-night median looking healthy.')}</div>`;
  }
  /* Each cause that `detectorStability` can name has its own sentence. A cause with no sentence here
     prints its name, so a new cause is never an empty block. */
  function stabilityRefusalText(v) {
    const c = v.stabilityCounts || {};
    const texts = {
      'too-few-feet': `The app found ${c.nSelf} beats, and this measurement needs ${c.minPairs}.`,
      'too-few-markers': `The device wrote ${c.nDevice} beat markers, and this measurement needs 3 or more.`,
      'too-few-pairs': `Only ${c.matched} beats of the app have a device marker near them, and this measurement needs ${c.minPairs}.`,
      'no-time-span': 'The paired beats cover no time.',
      'short-curve': 'The record gives fewer than 3 averaging times.',
      'no-slope': 'The differences between the two detectors give no slope.'
    };
    return texts[v.stabilityReason] || `Reason: ${v.stabilityReason || 'not given'}.`;
  }
  function stabilityBlock(v) {
    if (!v || !v.usable) return '';
    if (!v.stability) {
      // Absent for a REASON, and the reason is the interesting part — say it rather than hide the row.
      return v.source === 'device-ppi'
        ? `<div class="q-note" style="margin-top:14px"><b>Detector stability</b> <span class="dim">— not available for a <code>*_PPI.txt</code> source.</span>${fold('Why this source cannot give it', `This measurement needs both detectors' beat TIMES on one axis; the companion file carries intervals plus the host's arrival stamps, so differencing against it would measure BLE transport jitter on top of detector jitter and report the sum as detector noise. A worse answer than none.`)}</div>`
        : `<div class="q-note" style="margin-top:14px"><b>Detector stability</b> <span class="dim">— not available. ${stabilityRefusalText(v)}</span></div>`;
    }
    const s = v.stability;
    const good = s.slope < -0.75;
    return `<div class="q-note" style="margin-top:14px">
      <div style="font-weight:700;margin-bottom:4px">Detector stability vs averaging time <span class="dim" style="font-weight:400"> · overlapping Allan deviation</span></div>
      <div class="q-grid" style="margin:8px 0">
        <div class="q-stat"><div class="q-val ${good ? 'ok' : 'warn'}">${s.slope}</div><div class="q-lbl">slope${evBadge('Detector stability')}</div><div class="q-sub">${s.noise}</div></div>
        <!-- ppm, NOT milliseconds, and this is deliberate — do not "fix" it back because ms reads friendlier.
             sigma_y is a RATE (the fields still named …Ms are ms/s, kept only for back-compat). Converting to a
             duration is sigma_y(tau) x tau ONLY up to a noise-type-dependent factor — TDEV's sqrt(3) holds for
             white PM alone — so rendering that product as plain "ms" would replace a wrong UNIT with a fabricated
             PRECISION, which is the failure the evidence-badge rules exist to prevent. Doing it honestly means
             routing the classifier's verdict into display, to produce a number LESS comparable than this one.
             Two sigma_y values at two taus also carry the CURVE'S SHAPE (that difference is the slope, the whole
             point of the card); in ms the long-tau slot is dominated by the tau multiplication and the shape
             drowns. CLAUDE.md §7's "never quote ppm without its tau" is satisfied by the labels below. -->
        <div class="q-stat"><div class="q-val neutral">${s.atShortestPpm < 0.01 ? s.atShortestPpm.toExponential(1) : s.atShortestPpm.toFixed(1)}</div><div class="q-lbl">per beat${evBadge('Detector stability')}</div><div class="q-sub">ppm &sigma;<sub>y</sub>(&tau;<sub>0</sub>)</div></div>
        <div class="q-stat"><div class="q-val neutral">${s.atLongestPpm < 0.01 ? s.atLongestPpm.toExponential(1) : s.atLongestPpm.toFixed(1)}</div><div class="q-lbl">over ${s.tauMaxSec >= 60 ? Math.round(s.tauMaxSec / 60) + ' min' : s.tauMaxSec + ' s'}${evBadge('Detector stability')}</div><div class="q-sub">ppm &sigma;<sub>y</sub>(&tau;)</div></div>
        <div class="q-stat"><div class="q-val neutral">${s.optimalTauSec >= 60 ? Math.round(s.optimalTauSec / 60) + ' min' : s.optimalTauSec + ' s'}</div><div class="q-lbl">best averaging window${evBadge('Detector stability')}</div><div class="q-sub">${s.nPaired} beats paired</div></div>
      </div>
      ${fold(
        'What this measures, and how to read the slope',
        `<b>What this is.</b> How much PpgDex's own beat detector and the ring's firmware detector disagree — plotted against how long you average. Both watch the <i>same heart</i> through the <i>same file</i>, so the heartbeat itself cancels out of the difference and what is left is detector noise alone. The technique is standard in clock metrology (the usual way to ask whether an oscillator's error shrinks with averaging); applying it to two <i>detectors</i> rather than two clocks is the unusual part, and it works for the same reason: a difference between two observers of one signal is exactly what the statistic is built for. It exists because a single standard deviation cannot answer the question — for several common noise types SD grows with sample count instead of settling (NIST SP&nbsp;1065).
      <br><br><b>Why ppm and not milliseconds.</b> &sigma;<sub>y</sub> is a <i>rate</i> — how fast the two detectors drift apart per unit of averaging time — not a duration. Turning it into &ldquo;milliseconds of disagreement&rdquo; means multiplying by the averaging window, and that step is only exact once the <i>noise type</i> above is known; the factor differs between them. Quoting a millisecond figure without it would look more precise than the measurement is. Read the two numbers against each other instead: their ratio across the two averaging times <i>is</i> the slope.
      <br><br><b>How to read the slope.</b> <b>−1</b> pure jitter, averages away fast · <b>−½</b> benign · <b>0</b> a floor, more averaging buys nothing · <b>+½</b> wander · <b>+1</b> drift, must be removed not averaged through.
      <br><br><b>What this one licenses.</b> ${
        good
          ? `At ${s.slope} the disagreement is <b>jitter with no floor</b> — it keeps shrinking the longer you average, out to ${s.tauMaxSec >= 60 ? Math.round(s.tauMaxSec / 60) + ' minutes' : s.tauMaxSec + ' seconds'} here. So a <b>sustained</b> divergence between the two detectors is a <b>real fault</b> and cannot be accumulated noise, which is what makes the firmware beat a usable independent check on our own pipeline. It also explains why the rMSSD row above disagrees more than the Mean row: rMSSD is a first-difference statistic, i.e. the shortest averaging time, where this curve is at its worst.`
          : `At ${s.slope} the disagreement does <b>not</b> average away cleanly (${s.meaning}). Treat a divergence between these two detectors with caution: part of it is irreducible, so it is weaker evidence of a real fault than a −1 slope would be, and averaging past ${s.optimalTauSec >= 60 ? Math.round(s.optimalTauSec / 60) + ' min' : s.optimalTauSec + ' s'} does not help.`
      }
      <br><span class="dim">Not a measure of the heart. Run <i>intervals</i> through this instead of the detector difference and it would report respiratory sinus arrhythmia and sleep-stage drift — HRV measured with an instrument designed to make HRV vanish.</span>`
      )}
    </div>`;
  }

  function renderValidation(r) {
    const v = r.validation;
    let body;
    if (!v || !v.hasData) {
      /* Absent and empty need DIFFERENT text. One is a user action item, the other is a device fact
         with nothing to do about it — and telling someone to load a file they already loaded is
         worse than saying nothing. The "universal on this firmware" claim this comment used to carry
         (107 of 107 header-only) was falsified on re-measurement: it is CAPTURE MODE, not firmware.
         See the note above `validatePPI` in ppgdex-dsp.js. */
      body =
        v && v.filePresent
          ? `<div class="q-note" style="padding:20px 8px">A device <code>*_PPI.txt</code> was loaded and is <b>empty</b> — the Polar Sense wrote a header and no intervals. Nothing to cross-validate against. <b>This is a capture-mode fact, not a hardware limit:</b> in this corpus every header-only file is phone-captured, while box captures do carry intervals. PpgDex's <b>self-PPI</b> from the raw waveform stands alone here. <span class="dim">Its two fiducials (foot vs peak) still cross-check each other — see PPI fiducials above.</span></div>`
          : `<div class="q-note" style="padding:20px 8px">No firmware interval series available. PpgDex's <b>self-PPI</b> from the raw waveform stands alone; load a device <code>*_PPI.txt</code> to cross-validate. <span class="dim">An O2Ring finger recording needs no companion file — its <code>156</code> beat markers are read from the PPG file itself. This is a validation lane only — self-PPI is never replaced by firmware PPI, and PPI is never handed to PulseDex.</span></div>`;
    } else if (!v.usable) {
      /* ∅ THE CONTACT REFUSAL NAMES ITSELF. "Too sparse" told a reader to find more data, while the
         device had reported that it touched no skin — a different fact with a different action. The
         DSP publishes `reason: 'device-reports-no-skin-contact'` and `nDeviceContactZero`, and this
         branch is the surface that explains them (PG-2, Tern batch 53 C6). */
      body =
        v.reason === 'device-reports-no-skin-contact'
          ? `<div class="q-note" style="padding:20px 8px">Firmware intervals present, and the device reported <b>no skin contact</b> on ${v.nDeviceContactZero} of them. Those rows measured nothing, so they are out of the comparison and ${v.nDevice} remain — too few to validate against. Showing self-PPI only. <span class="dim">The contact bit reached the <b>device arm only</b> (<code>${v.contactFilterScope || 'device-arm'}</code>): the self-PPI below keeps every beat the waveform found, because the device rows carry the host's arrival stamps and not this recording's beat axis.</span></div>`
          : `<div class="q-note" style="padding:20px 8px">Firmware intervals present (${v.nDevice}) but too sparse / blocker-flagged to validate against${v.nDeviceContactZero ? `, after ${v.nDeviceContactZero} row(s) the device reported off-skin` : ''}. Showing self-PPI only.</div>`;
    } else {
      /* The ECGDex `valCard` shape (Metric · Self · Firmware · Δ · Verdict), because a per-metric Δ is
         the thing a reader can act on and a single blended "agreement %" is not — that number is
         computed from the MEANS alone, so it reads 99.3 % on a night whose rMSSD is 10.7 % apart.
         It is kept, below the table, labelled for what it actually measures. */
      const src = v.source === 'o2ring-marker' ? `O2Ring <code>156</code> beat markers <span class="dim">(in-band, no companion file)</span>` : `device <code>*_PPI.txt</code>`;
      const cell = (d) => (d == null ? `<td class="mono dim">—</td>` : `<td class="mono ${d < 5 ? 'ok' : d < 12 ? 'warn' : 'bad'}">${d}%</td>`);
      const pill = (d, lo, hi) =>
        d == null ? '' : d < lo ? `<span class="pill pill-green">Within ${lo} %</span>` : d < hi ? `<span class="pill pill-yellow">Close</span>` : `<span class="pill pill-red">Off</span>`;
      const nPill = Math.abs(v.nSelf - v.nDevice) / v.nDevice < 0.03 ? `<span class="pill pill-green">Match</span>` : `<span class="pill pill-yellow">Check</span>`;
      body = `<div class="tbl-wrap"><table class="data-table">
      <tr><th>Number</th><th>App</th><th>Device</th><th>Difference</th><th>Result</th></tr>
      <tr><td>Pulses${MetricRegistry.badge('measured', 'Beat counts — self from the waveform, firmware from the device file; each a direct count')}</td><td class="mono">${v.nSelf}</td><td class="mono">${v.nDevice}</td><td class="mono dim">${((100 * Math.abs(v.nSelf - v.nDevice)) / v.nDevice).toFixed(1)}%</td><td>${nPill}</td></tr>
      <tr><td>Mean interval${evBadge('Mean PPI')}</td><td class="mono">${v.selfMean} ms</td><td class="mono">${v.devMean} ms</td>${cell(v.dMean)}<td>${v.dMean < 2 ? `<span class="pill pill-green">Match</span>` : `<span class="pill pill-yellow">Drift</span>`}</td></tr>
      <tr><td>rMSSD${evBadge('rMSSD')}</td><td class="mono">${v.selfRMSSD} ms</td><td class="mono">${v.devRMSSD} ms</td>${cell(v.dRMSSD)}<td>${pill(v.dRMSSD, 5, 12)}</td></tr>
      <tr><td>SDNN, whole record${evBadge('SDNN')}</td><td class="mono">${v.selfSDNN} ms</td><td class="mono">${v.devSDNN} ms</td>${cell(v.dSDNN)}<td>${pill(v.dSDNN, 5, 12)}</td></tr>
    </table></div>
    <div class="q-note">Pulses: Match is below 3 %, Check is 3 % or more. Mean interval: Match is below 2 %, Drift is 2 % or more. rMSSD and SDNN: Within 5 % is below 5 %, Close is from 5 % to less than 12 %, Off is 12 % or more. Both series get the same correction here. These values can thus differ from the values on the other pages.</div>
    <div class="q-note">This is a validation lane only: self-PPI is never replaced by firmware PPI.</div>
    ${fold(
      'How the two series are compared',
      `Self-PPI (${v.nSelf} intervals from the optical waveform) against ${src}. <b>Both sides are artifact-corrected</b> with the same optical threshold, so the comparison measures the two detectors rather than one side's artifact rejection — ${v.devEctopyCorrected} firmware beat${v.devEctopyCorrected === 1 ? '' : 's'} corrected (raw firmware rMSSD ${v.devRawRMSSD} → ${v.devRMSSD} ms) against ${v.selfEctopyCorrected} on the self side. Uncorrected, this row can invert: a firmware series carrying more artifact reads as if <i>we</i> were over-smoothing.
    <span class="dim">Mean-only agreement ${v.deviceAgreementPct}% — that figure comes from the means alone and cannot see the rMSSD/SDNN rows above it.</span>`
    )}${
      /* ∅ F1 (item 319) · the count said rows left, and no surface said WHICH ARM lost them. The
         self column of this table reads the waveform's own beats, which no contact filter reached,
         so the note names the scope rather than leaving the reader to assume a record-wide filter. */
      v.nDeviceContactZero
        ? `<div class="q-note"><b>Contact bit — device arm only.</b> The device reported no skin contact on ${v.nDeviceContactZero} row${v.nDeviceContactZero === 1 ? '' : 's'}, and those left the firmware column.${fold('Why the app column keeps its beats', `The self column keeps every beat the waveform found: the device rows carry the host's arrival stamps, so they place no span on this recording's beat axis (<code>${v.selfContactFilterReason || 'device-stamps-are-host-arrivals-off-the-beat-axis'}</code>).`)}</div>`
        : ''
    }${
      /* ∅ AND THE ROWS WITH NO READING AT ALL SAY SO (Shrike ABS-gate 935 S2). The note above fires
         on the `0` cells alone, so a file whose contact column the writer left empty read as a worn
         night: no count, no sentence, a clean device arm. The rows stay in the comparison, and this
         names the filter's own population so the reader can see what it examined. */
      v.nDeviceContactAbsent
        ? `<div class="q-note"><b>Contact bit — ${v.nDeviceContactRead ? 'read on part of the night' : 'never read'}.</b> ${v.nDeviceContactAbsent} device row${v.nDeviceContactAbsent === 1 ? '' : 's'} carried no contact reading, and ${v.nDeviceContactRead} carried one. <span class="dim">${v.nDeviceContactRead ? 'The contact count above therefore covers part of the night only.' : 'The contact filter examined nothing on this file, so a clean device arm here is unmeasured rather than confirmed.'}</span>${fold('What happens to those rows', 'Those rows stay in the firmware column, because an absent bit accuses nothing.')}</div>`
        : ''
    }${stabilityBlock(v)}`;
    }
    /* APPENDED OUTSIDE the branches above, deliberately. The device's beat markers are in the PPG file
       itself, so the referee exists whether or not a `*_PPI.txt` comparison does — gating it on
       `v.usable` would hide it on exactly the recordings that have no companion file, which is most
       O2Ring nights. `deviceBeatBlock` renders its own refusal when there is nothing to measure. */
    $('validationCard').innerHTML = body + deviceBeatBlock(r.deviceBeats);
    $('validationSection').style.display = 'block';
  }

  /* ∅ ONE DISC PER COLUMN, NEVER ONE PER CELL (BD-1, board finding 317). The event table, the
     summary chips and the review timeline each printed a number with no tier beside it. Every
     PpgDex event is detected off the measured signal and each `conf` is SQI × the motion gate, so
     the tier is a fact of the COLUMN, and the cite is the one `#gangliorSection` already states.
     The chips are a count of what the session emitted. An absent engine says so in words, in the
     form `integrator-render.js:1511` uses for a slot that carries no disc. */
  var _PG_CONF_CITE = 'Events detected directly off the measured signal \u00b7 conf = SQI \u00d7 motion gate';
  var _PG_COUNT_CITE = 'A count of the events this session emitted, by impulse \u2014 counted, not modelled.';
  var _PG_SURGE_CITE = 'Rule of thumb: a rise of more than 8 bpm between two windows of 5 minutes. No source gives this limit.';
  var _PG_FIXED_CITE = 'Rule of thumb: this event always has the same confidence. The app does not calculate it.';
  function _pgThumb(cite) {
    var R = window.MetricRegistry;
    if (R && typeof R.badge === 'function') return R.badge('heuristic', cite);
    return '<span class="ev-none" title="The evidence engine did not load, so this value carries no tier.">tier not stated</span> ';
  }
  function _pgColDisc(cite) {
    var R = window.MetricRegistry;
    if (R && typeof R.badge === 'function') return R.badge('measured', cite);
    return '<span class="ev-none" title="The evidence engine did not load, so this column carries no tier.">tier not stated</span> ';
  }

  /* The page names each event in plain words. The export keeps the codes, because other apps read them. */
  const EVENT_NAMES = {
    hrv_drop: 'Fall of rMSSD',
    autonomic_surge: 'Pulse rate surge',
    cvhr_cluster: 'Group of pulse rate cycles',
    perfusion_drop: 'Fall of perfusion',
    motion_artifact_segment: 'Strong movement',
    pulse_morphology_shift: 'Change of the pulse shape',
    contact_loss: 'Contact lost',
    movement_onset: 'Movement starts'
  };
  /* The events whose confidence is a rule of thumb. Each value has its own mark, because one title cannot name two grades (Tern #30917). */
  const THUMB_CONF = {
    autonomic_surge: _PG_SURGE_CITE,
    motion_artifact_segment: _PG_FIXED_CITE,
    movement_onset: _PG_FIXED_CITE
  };
  const plainWord = (k) =>
    _pgesc(
      String(k)
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .replace(/_/g, ' ')
        .toLowerCase()
    );
  const eventName = (k) => (Object.hasOwn(EVENT_NAMES, k) ? EVENT_NAMES[k] : plainWord(k));
  const SENSOR_NAMES = { acc: 'movement', gyro: 'turn', mag: 'magnetic' };
  const META_NAMES = {
    rmssdFrom: ['rMSSD before', ' ms'],
    rmssdTo: ['rMSSD after', ' ms'],
    ampBpm: ['rise', ' bpm'],
    position: ['sensor position', ''],
    positionConf: ['confidence of the position', ''],
    magInterference: ['magnetic interference', ''],
    motionIndex: ['movement index', '']
  };
  /** Each value of the event in words. A value with no name of its own shows its key. */
  function eventDetail(e) {
    const said = e.impulse === 'autonomic_surge' ? ['Pulse rate rise of more than 8 bpm between two windows of 5 minutes. The cause is not known.'] : [];
    const list = Object.entries(e.meta || {}).map(([k, v]) => {
      if (k === 'streams' && Array.isArray(v)) return 'sensors: ' + v.map((x) => (Object.hasOwn(SENSOR_NAMES, x) ? SENSOR_NAMES[x] : _pgesc(x))).join(', ');
      const [name, unit] = Object.hasOwn(META_NAMES, k) ? META_NAMES[k] : [plainWord(k), ''];
      return name + ' ' + (v == null ? '—' : v === true ? 'yes' : v === false ? 'no' : _pgesc(v) + unit);
    });
    return said.concat(list.length ? list.join(' · ') : []).join(' ');
  }

  function renderGanglior(r) {
    const ev = r.events || [];
    const counts = {};
    ev.forEach((e) => {
      counts[e.impulse] = (counts[e.impulse] || 0) + 1;
    });
    const chip = (k, col) => (counts[k] ? `<span class="g-chip ${col}">${counts[k]} ${eventName(k)}</span>` : '');
    $('gangliorSummary').innerHTML = ev.length
      ? _pgColDisc(_PG_COUNT_CITE) +
        chip('hrv_drop', 'bad') +
        chip('autonomic_surge', 'warn') +
        chip('cvhr_cluster', 'bad') +
        chip('perfusion_drop', 'warn') +
        chip('motion_artifact_segment', 'neutral') +
        chip('pulse_morphology_shift', 'warn') +
        chip('contact_loss', 'bad') +
        chip('movement_onset', 'neutral')
      : '<span class="g-chip ok">No events</span>';
    /* A file with no clock holds each event's distance from its first sample, so the row prints that
       and not the word `null` (JAY-ECG-2, the PpgDex twin). */
    const elapsed = (s) => {
      const n = Math.round(s),
        p = (x) => String(x).padStart(2, '0');
      return '+' + (n >= 3600 ? Math.floor(n / 3600) + ':' + p(Math.floor(n / 60) % 60) : Math.floor(n / 60)) + ':' + p(n % 60);
    };
    const evTime = (e) => (e.t != null ? e.t : Number.isFinite(e._sec) ? elapsed(e._sec) : '—');
    const rows = ev
      .slice(0, 60)
      .map(
        (e) =>
          `<tr><td class="mono">${evTime(e)}</td><td>${e.impulse === 'autonomic_surge' ? _pgThumb(_PG_SURGE_CITE) : ''}${eventName(e.impulse)}</td><td class="mono">${Object.hasOwn(THUMB_CONF, e.impulse) ? _pgThumb(THUMB_CONF[e.impulse]) : _pgColDisc(_PG_CONF_CITE)}${e.conf}</td><td class="dim">${eventDetail(e)}</td></tr>`
      )
      .join('');
    $('gangliorBody').innerHTML = ev.length
      ? `<table class="data-table"><thead><tr><th>Time</th><th>Event</th><th>Confidence</th><th>Detail</th></tr></thead><tbody>${rows}</tbody></table>${ev.length > 60 ? `<div class="dim" style="padding:6px 4px">${ev.length - 60} more events are in the export</div>` : ''}`
      : `<div class="q-note" style="padding:16px 8px;text-align:center">No events: no fall of rMSSD, no fall of perfusion and no long movement in this session.</div>`;
    $('gangliorSection').style.display = 'block';
  }

  /* The printed name of a row, where the name of the registry is a short code. The badge reads the registry name. */
  const PLAIN = {
    'Mean PPI': 'Mean interval',
    'Dicrotic notch': 'Second wave (notch)',
    'Clean beats': 'Clean pulses',
    Analyzable: 'Usable signal',
    'Mean SQI': 'Mean signal score',
    'Motion-rejected': 'Strong movement',
    'Correction rate': 'Intervals corrected',
    'Amplitude LF%': 'Amplitude LF',
    'Amplitude HF%': 'Amplitude HF'
  };
  function renderTable(r) {
    const f = r._fmt || DSP;
    const fr = (v) => (v == null ? '<span class="dim">—</span>' : v);
    const minus = (v) => (Number.isFinite(v) ? fr(v).toLocaleString('en-US', { maximumFractionDigits: 20 }).replace('-', '−') : fr(v));
    // status pill — mirrors OxyDex's Full Metrics Table (OK / WATCH / FLAG)
    const pill = (st) =>
      st === 'ok'
        ? '<span class="pill pill-green">OK</span>'
        : st === 'warn'
          ? '<span class="pill pill-yellow">WATCH</span>'
          : st === 'bad'
            ? '<span class="pill pill-red">FLAG</span>'
            : '<span class="dim">—</span>';
    // rows: [metric, value, unit, note, status?] — status optional, '' ⇒ no pill.
    const sec = (title, rows) =>
      `<tr class="tbl-sec"><td colspan="5"><span class="tbl-in">${title}</span></td></tr>` +
      rows
        .map(
          ([m, v, u, n, st, name]) =>
            `<tr><td class="fmt-m">${evBadge(m)}${name || PLAIN[m] || m}</td><td class="mono ${st || ''}">${minus(v)}</td><td class="dim">${u || ''}</td><td>${pill(st || '')}</td><td class="dim">${n || ''}</td></tr>`
        )
        .join('');
    const fq = r.freq || {};
    const us = r.tier === 'ultra-short';
    const hold = window.PPGProfile.gradeHold(r);
    const rmG = window.PPGProfile.rmssdGrade(r, r.rmssd);
    const sdG = window.PPGProfile.sdnnGrade(r);
    const cut = window.PPGProfile.settleCut(r);
    let html = `<table class="data-table"><thead><tr><th>Metric</th><th>Value</th><th>Unit</th><th>Status</th><th>Note</th></tr></thead><tbody>`;
    html += sec('Recording', [
      ['Start (wall clock)', f.fmtDateTime(r.t0Ms), '', 'clock time of the file' + (cut && cut.startSec > 0 ? ' · the analysed part starts ' + +(cut.startSec / 60).toFixed(1) + ' min later' : '')],
      /* The value is the analysed span. When the edge-settle floor cut the record, the note names the
         recorded span, so no reader takes 21.2 min for the length of a 30 min file. */
      ['Duration', window.PPGProfile.durMinText(r), 'min', r.tier + (cut ? ' · ' + window.PPGProfile.durText(r) + ' (the ends are left out)' : ''), us ? 'warn' : 'ok'],
      ['Sample rate', r.fs, 'Hz', 'from the median step of the sensor clock'],
      /* F1 — THE REASON IS PUBLISHED, SO NO SURFACE INVENTS ITS OWN. `channelReason` now names a
         second refusal beside the unscored one: a rank whose column the beat vote refuses. A row
         that explained the null itself read the older cause onto the newer one. */
      ['Channel used', r.channel == null ? '—' : 'ch' + r.channel, '', r.channelReason || (r.ledVoterCount != null ? 'best signal of ' + r.ledVoterCount + ' green light sensors' : 'best signal')],
      ['Pulses detected', r.nPulses, '', 'start and top of each pulse']
    ]);
    html += sec('Variability in time (from the pulse intervals)', [
      ['Mean PPI', r.meanRR, 'ms', 'pulse to pulse'],
      ['Pulse rate', r.dispHr, 'bpm', '', hrStat(r.dispHr)],
      [
        'SDNN',
        window.PPGProfile.sdnnShown(r),
        'ms',
        sdG.hold ? (sdG.basis && sdG.hold !== hold ? sdG.basis + ' · ' : '') + sdG.hold : sdG.basis || '≥50 good',
        sdG.hold ? '' : window.PPGProfile.sdnnBand(window.PPGProfile.sdnnShown(r))
      ],
      /* The tile above this table takes no class, and this row takes no pill: no limit of the rMSSD has
         a source (Tern #25157 section 3). The note is the text of the one rule `rmssdGrade` (#20193). */
      ['rMSSD', r.rmssd, 'ms', [rmG.text, window.PPGProfile.rmssdPulseNote(r.rmssd)].filter(Boolean).join(' · '), ''],
      ['pNN50', r.pnn50, '%', ''],
      ['ln rMSSD', r.lnRMSSD, '', ''],
      ['Triangular index', r.triIdx, '', '']
    ]);
    if (r.timingCompare) {
      const v = secondTiming(r.timingCompare);
      html += sec('A second way to time each pulse (a comparison)', v.rows);
    }
    html += sec('Poincaré', [
      ['SD1', r.sd1, 'ms', 'short-term'],
      ['SD2', r.sd2, 'ms', 'long-term'],
      ['SD1/SD2', r.sd1sd2, '', ''],
      ['Ellipse area', r.ellArea, 'ms²', '']
    ]);
    html += sec('Frequency (Lomb–Scargle)', [
      ['VLF', fq.vlf, 'ms²', ''],
      ['LF', fq.lf, 'ms²', ''],
      ['HF', fq.hf, 'ms²', ''],
      ['LF/HF', fq.lfhf, '', 'LF power divided by HF power'],
      ['LF n.u.', fq.lfnu, 'n.u.', ''],
      ['HF n.u.', fq.hfnu, 'n.u.', ''],
      ['Total power', fq.totalPower, 'ms²', '']
    ]);
    /* PPGV — the three dimensionless figures, each badged through `sec`, and the caution in the row
       beneath them (brief §4, condition 7). A record with no valid window prints its reason. */
    if (r.pav) {
      const pv = r.pav;
      const pvN =
        pv.lfhf != null
          ? 'median of ' + pv.nWindowsValid + ' of ' + pv.nWindows + ' windows of ' + pv.windowSec + ' s'
          : (pv.reason === 'no-band-wave' ? 'no window holds a wave in both bands' : pv.reason || '') +
            (pv.nWindowsReadable ? ' · ' + pv.nWindowsValid + ' of ' + pv.nWindowsReadable + ' readable windows hold a wave in both bands' : '');
      html += sec('Pulse-amplitude variability (waves above the noise)', [
        ['Amplitude LF%', r.pavLfPct, '%', pvN],
        ['Amplitude HF%', r.pavHfPct, '%', ''],
        ['Amplitude LF/HF', r.pavLfhf, '', 'not the LF/HF of the interval']
      ]);
      html += `<tr><td colspan="5" class="dim" id="pavCaution"><span class="tbl-in">${pv.caution}</span></td></tr>`;
    }
    html += sec('Nonlinear', [
      ['DFA α1', r.dfa1, '', 'app limit 0.9 to 1.2', r.dfa1 == null || hold || r.hrvLowConfidence ? '' : r.dfa1 >= 0.9 && r.dfa1 <= 1.2 ? 'ok' : 'warn'],
      ['SampEn', r.sampen, '', r.sampen == null && r.sampenReason ? 'no value: ' + r.sampenReason : 'how irregular the series is']
    ]);
    const morphPb = window.PPGProfile.perfusionBand(r.morph ? r.morph.perfusionIndexPct : null, r.site);
    if (r.morph)
      html += sec('Pulse shape', [
        ['Rise time', r.morph.riseTimeMs, 'ms', 'start to top of the pulse'],
        ['Pulse width', r.morph.pulseWidthMs, 'ms', 'at half height'],
        [
          'Dicrotic notch',
          r.morph.dicroticNotchPresent === true ? 'present' : r.morph.dicroticNotchPresent === false ? 'absent' : '—',
          '',
          r.morph.dicroticNotchPresent == null ? 'not resolved — ' + (r.morph.dicroticNotchReason || 'no reason given') : '',
          r.morph.dicroticNotchPresent === true ? 'ok' : ''
        ],
        ['Notch time', r.morph.notchTimeMs, 'ms', 'start of the pulse to the second wave'],
        ['Augmentation index', r.morph.augmentationIndexPct, '%', 'height of the second wave against the top'],
        ['Reflection index', r.morph.reflectionIndex, '', 'second top divided by the first top'],
        ['SDPPG b/a', r.morph.sdppgBA, '', 'second curve of the pulse (Takazawa)'],
        ['Aging index', r.morph.sdppgAGI, '', 'second curve of the pulse: (b − c − d − e) ÷ a'],
        [
          'Perfusion index',
          r.morph.perfusionIndexPct,
          '%',
          window.PPGProfile.perfAbsentText(r.morph.perfusionIndexPct, r.morph.perfusionIndexReason) || (morphPb.why ? 'pulse part of the light · ' + morphPb.why : 'pulse part of the light'),
          r.morph.perfusionIndexPct == null || morphPb.why ? '' : morphPb.sev
        ]
      ]);
    html += sec('Quality', [
      [
        'Analyzable',
        r.analyzablePct,
        '%',
        r.hrvRefusal ? 'no pulse contact' : pctAbsent(r.analyzablePct) ? 'no beats detected' : window.PPGProfile.withBeatCount('', r),
        pctCls(r.analyzablePct, 90, 75)
      ],
      ['Clean beats', r.cleanBeatPct, '%', pctAbsent(r.cleanBeatPct) ? 'no beats detected' : window.PPGProfile.withBeatCount('signal score 0.5 or more', r), pctCls(r.cleanBeatPct, 85, 65)],
      ['Mean SQI', sqiTxt(r), '', sqiAbsent(r) ? 'no beats detected' : window.PPGProfile.withBeatCount('0 to 1, for each pulse', r), sqiCls(r, 0.7, 0.5)],
      [
        'Motion-rejected',
        r.motionRejectedPct,
        '%',
        r.motionRejectedPctReason ? 'the movement check did not run' : window.PPGProfile.withBeatCount('both movement sensors', r, 'examined'),
        pctClsDown(r.motionRejectedPct, 10, 30)
      ],
      [
        'Correction rate',
        r.correctionRate == null ? '—' : r.correctionRate,
        '%',
        r.correctionRate == null ? 'no intervals' : 'of the intervals between pulses',
        r.correctionRate == null ? 'neutral' : r.correctionRate < 5 ? 'ok' : r.correctionRate < 12 ? 'warn' : 'bad'
      ]
    ]);
    html += '</tbody></table>';
    $('metricsTable').innerHTML = html;
    $('tableSection').style.display = 'block';
  }

  // ════════════════════════════════════════════════════════════════════════
  //  SESSION SWITCHER + CROSS-NIGHT
  // ════════════════════════════════════════════════════════════════════════
  /* §∅ AN ABSENT STAMP IS NOT 1970. `sessionsSorted` once sorted on `(a.t0Ms || 0)`, so a session
     with no parsed stamp took the FIRST place in the switcher and read as the oldest one. A record
     with no finite stamp now sorts AFTER every dated one and keeps its insertion order; a measured
     stamp of 0 is still a stamp. The helper stays LOCAL and pure so tests/dex-tests.js can slice it
     out of this source and run it. Twin of `_byStamp` in ecgdex-app.js. */
  function _pgByStamp(key) {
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
  function sessionsSorted() {
    return Object.values(allSessions).sort(_pgByStamp('t0Ms'));
  }
  /* Three sensors of one night start within minutes of each other, so a start time does not tell them apart. */
  function sensorTag(s) {
    /* #9465 — the switcher's own four-branch copy of the device rule. It now reads the one helper,
       so a name the device line shows and a name the switcher shows cannot diverge. An unnamed
       device prints nothing here: the row is a chooser, and the device line carries the reason. */
    const id = DSP.deviceIdentity(s);
    return id.deviceKey === 'unknown' ? '' : ' · ' + id.deviceKey;
  }
  /* A number of the session list with its evidence mark. An absent value has no mark. */
  function sideVal(label, v, text) {
    return `<span class="side-val">${Number.isFinite(v) ? evBadge(label) : ''}${text}</span>`;
  }
  function renderSwitcher() {
    const list = sessionsSorted();
    const wrap = $('sessionSwitcher');
    if (list.length <= 1) {
      wrap.style.display = 'none';
      return;
    }
    wrap.style.display = 'block';
    wrap.innerHTML =
      `<div class="sec-label">Sessions · ${list.length}</div>` +
      list
        .map((s) => {
          const key = s.t0Ms != null ? String(s.t0Ms) : 'nodate_' + s.fname;
          const active = key === activeKey;
          const q = pctCls(s.analyzablePct, 90, 75);
          return `<button class="sess-item ${active ? 'active' : ''}" data-key="${key}">
      <div class="si-top"><span class="si-date">${DSP.fmtDateTime(s.t0Ms)}${sensorTag(s)}</span><span class="si-q ${q}">${sideVal('% Analyzable', s.analyzablePct, pctTxt(s.analyzablePct))}</span></div>
      <div class="si-sub">${s.durMin == null ? numTxt(s.durMin) + ' min' : window.PPGProfile.durText(s)} · ${sideVal('Pulse HR', s.dispHr, numTxt(s.dispHr) + ' bpm')} · ${sideVal('rMSSD', s.rmssd, 'rMSSD ' + numTxt(s.rmssd))}</div></button>`;
        })
        .join('');
    wrap.querySelectorAll('.sess-item').forEach((btn) =>
      btn.addEventListener('click', () => {
        activeKey = btn.getAttribute('data-key');
        try {
          localStorage.setItem('ppgdex_active', activeKey);
        } catch {}
        renderSession(allSessions[activeKey]);
      })
    );
  }

  /* §9.4 AT THE REPORTING LAYER — this card counts SESSIONS, and it used to name every one of them a
     night: "your N-night baseline", "Newest night vs baseline", "each night's analyzable %". One night
     captured as an overnight session plus a next-morning fragment therefore read as two nights of
     baseline (Kestrel vigil audit of the 2026-11-04 night), and the engine itself declares the unit a
     recording, never a night. Each count keeps the unit it counted, and the true span is reported
     beside it over the owner-ruled noon fold (briefs/NIGHT-IS-THE-RECORDING-2026-10-05-BRIEF.md,
     ruled + built 2026-10-13; the JS copy this follows is pat-feasibility.js nightKeyOfMs): a session
     that starts before noon folds into the previous evening, so both files of one night carry one
     key. A session with NO stamp is attributed to no day and counted apart — never folded into the
     span as if it were dated (∅). */
  function _pgNightKey(tMs) {
    const d = new Date(tMs);
    let ms = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    if (d.getUTCHours() < 12) ms -= 86400000;
    const b = new Date(ms);
    return b.getUTCFullYear() + '-' + ('0' + (b.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + b.getUTCDate()).slice(-2);
  }
  function _pgNightSpan(list) {
    const keys = {};
    let undated = 0;
    (list || []).forEach((s) => {
      if (s.t0Ms == null || !isFinite(s.t0Ms)) {
        undated++;
        return;
      }
      keys[_pgNightKey(s.t0Ms)] = 1;
    });
    const n = Object.keys(keys).length;
    return n + ' noon-to-noon day' + (n === 1 ? '' : 's') + (undated ? ' · ' + undated + ' undated, attributed to no day' : '');
  }

  const _pgDay = (tMs) => (Number.isFinite(tMs) ? new Date(tMs).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' }) : 'no date');
  /** The labels under a chart of nights: the date of a night, at most six of them. */
  function nightStops(list) {
    const f = (x) => (list[Math.round(x)] ? _pgDay(list[Math.round(x)].t0Ms) : '');
    f.full = () => {
      const step = Math.max(1, Math.ceil(list.length / 5));
      return list.map((s, i) => ({ x: i, label: f(i) })).filter((q) => q.x % step === 0);
    };
    return f;
  }
  function renderCrossNight() {
    const list = sessionsSorted();
    const card = $('crossNightSection');
    if (list.length < 2) {
      card.style.display = 'none';
      return;
    }
    card.style.display = 'block';
    const CN = window.PPGCross;
    /* `name` is the printed text and `label` finds the badge. The trend keeps the whole-record SDNN on
       every session, and the hero shows the 5-minute median, so the row names its window. */
    const metrics = [
      { k: 'rmssd', label: 'rMSSD', unit: 'ms', good: 'up', get: (s) => s.rmssd },
      { k: 'sdnn', label: 'SDNN', name: 'SDNN, whole record', unit: 'ms', good: 'up', get: (s) => s.sdnn },
      { k: 'hr', label: 'Pulse HR', name: 'Pulse rate', unit: 'bpm', good: 'down', get: (s) => s.dispHr },
      { k: 'pi', label: 'Perfusion', name: 'Perfusion index', unit: '%', good: 'up', get: (s) => s.perfusionIndex },
      { k: 'ai', label: 'Aug. index', name: 'Augmentation index', unit: '%', good: 'down', get: (s) => (s.morph ? s.morph.augmentationIndexPct : null) },
      { k: 'motion', label: 'Motion-rej', name: 'Strong movement', unit: '%', good: 'down', get: (s) => s.motionRejectedPct }
    ];
    /* §∅ — A SESSION WHOSE COVERAGE WAS NEVER MEASURED EARNS NO WEIGHT, NOT THE FLOOR WEIGHT.
       This read `(s.analyzablePct || 0)`, so an absent share became 0 % and then took the 0.05 floor:
       one absence was weighted as if it had been measured at almost zero coverage, and nothing in the
       output said so. `crossNight` substitutes 1 for an absent `w` (`pts.map((p) => (p.w != null ? p.w : 1))`),
       so passing the null through would be worse still. Such a session leaves the weighted fit, and the
       note below says how many did. */
    const weightedList = list.filter((s) => !pctAbsent(s.analyzablePct));
    const unweighted = list.length - weightedList.length;
    const cov = weightedList.map((s) => Math.max(0.05, s.analyzablePct / 100));
    let rows = '';
    const cards = [],
      charts = [];
    const headline = [];
    /* The box speaks of the newest session, so it takes a z only from the newest DATED session of the
       whole list. A metric with no value there has its z on an older session. */
    const newestMs = window.PPGProfile.newestStamp(list);
    let ownZ = 0,
      based = 0;
    const facts = [];
    metrics.forEach((m) => {
      const series = weightedList.map((s, i) => ({ x: i, t: s.t0Ms, v: m.get(s), w: cov[i] })).filter((p) => p.v != null && isFinite(p.v));
      if (series.length < 2) {
        return;
      }
      const st = CN.crossNight(series, { good: m.good });
      const spark = UI.lineChart(
        series.map((p) => ({ x: p.x, y: p.v })),
        trendColor(st.trendLabel, m.good),
        { W: 220, H: 84, med: st.mean, fixed: true, noX: true, yfmt: (y) => String(+y.toFixed(Math.abs(y) < 10 ? 2 : 0)) }
      );
      const trCol = st.trendLabel === 'improving' ? 'ok' : st.trendLabel === 'declining' ? 'bad' : 'neutral';
      // One text for the table, the cards and the comparison box.
      const zSign = st.zLatest > 0 ? '+' : st.zLatest < 0 ? '−' : '';
      const zText = st.zLatest == null ? '—' : (st.zSaturated ? (st.zLatest > 0 ? '≥ ' : '≤ ') : '') + zSign + Math.abs(st.zLatest) + 'σ';
      const direction = window.CrossNightEnvelope ? window.CrossNightEnvelope.trendText(st.trendLabel, st.trendLabelReason) : st.trendLabel;
      rows += `<tr>
      <td class="cn-metric fmt-m">${evBadge(m.label)}${m.name || m.label}<span class="dim"> ${m.unit}</span></td>
      <td class="cn-spark">${spark}</td>
      <td class="mono">${st.mean}<span class="dim"> ${window.PPGProfile.spreadText(st)}</span></td>
      <td class="mono">${st.cv == null ? '—' : st.cv + '%'}</td>
      <td class="mono">${st.slopePerDay == null ? '—' : (st.slopePerDay > 0 ? '+' : '') + st.slopePerDay}<span class="dim">/d</span></td>
      <td class="mono">${st.tau == null ? '—' : st.tau} <span class="dim">p${st.p == null ? '—' : st.p}</span></td>
      <td><span class="cn-trend ${trCol}">${direction}</span></td>
      <td class="mono"><span class="cn-z">${zText}</span></td>
    </tr>`;
      const last = series[series.length - 1];
      cards.push(
        window.DexParts.tile(
          'cal',
          m.name || m.label,
          m.label,
          String(last.v),
          m.unit,
          `<span class="pp-r"><i>Night</i><span>${!Number.isFinite(last.t) ? 'Recording with no date' : (last.t === newestMs ? 'Newest recording' : 'Newest recording with a value') + ', ' + _pgDay(last.t)}</span></span><span class="pp-r"><i>Compared</i><span>${!Number.isFinite(last.t) ? 'no comparison, this recording has no date' : st.zLatest == null ? 'Too few recordings before' : zText + ` from the ${st.n - 1} recording${st.n === 2 ? '' : 's'} before`}</span></span>`
        )
      );
      charts.push(
        `<div class="card"><div class="card-h">${m.name || m.label}${evBadge(m.label)}</div><div class="mini-sub">${direction}, dashed line: mean of ${st.n} recordings</div>` +
          UI.lineChart(
            series.map((p) => ({ x: p.x, y: p.v })),
            UI.COLORS.teal,
            {
              W: 330,
              H: 170,
              fixed: true,
              med: st.mean,
              xfmt: nightStops(weightedList),
              yfmt: (y) => +y.toFixed(Math.abs(y) < 10 ? 2 : 0) + ' ' + m.unit,
              label: (m.name || m.label) + ', one point for each recording'
            }
          ) +
          '</div>'
      );
      const zOwn = st.zLatest != null && newestMs != null && series[series.length - 1].t === newestMs;
      if (zOwn) ownZ++;
      facts.push({ name: m.name || m.label, label: m.label, unit: m.unit, st, own: zOwn, z: zText });
      if (st.n >= 3) based++;
      if (zOwn && Math.abs(st.zLatest) >= DexKernel.K.Z_HEADLINE) headline.push(`${m.name || m.label} ${zText} from the mean of the ${st.n - 1} recording${st.n === 2 ? '' : 's'} before`);
      if (st.ci && (st.ci[0] > 0 || st.ci[1] < 0) && st.n >= 7)
        headline.push(`${m.name || m.label} shifted ${st.deltaHalves > 0 ? '+' : '−'}${Math.abs(st.deltaHalves)}${m.unit} between the two halves. The 95 % range of this shift does not include 0.`);
    });
    if ($('cnTiles')) $('cnTiles').innerHTML = cards.join('');
    if ($('cnCharts')) $('cnCharts').innerHTML = charts.join('');
    $('crossNightTable').innerHTML =
      `<table class="data-table cn-table"><thead><tr><th>Number</th><th>Trend</th><th>Mean</th><th>Spread (CV)</th><th>Change each day</th><th>Mann–Kendall</th><th>Direction</th><th>Newest night</th></tr></thead><tbody>${rows}</tbody></table>`;
    $('crossNightHeadline').innerHTML = headline.length
      ? `<div class="cn-head-label">How the newest night compares</div>` + headline.map((h) => `<div class="cn-head-item">${h}</div>`).join('')
      : `<div class="cn-head-label">How the newest night compares</div><div class="cn-head-item dim">${window.PPGProfile.baselineText(ownZ, DexKernel.K.Z_HEADLINE, based)}</div>`;
    /* 🔴 F2 (item 311) · THE SLOPE'S CLOCK, NAMED ON THE CARD THAT PRINTS IT. The column above
       states a per-day slope, and the day it divides by is each session's `t0Ms`, which is a HOST
       stamp. A host axis that refused does not make the slope wrong — it leaves the slope
       unqualified — so this annotates and refuses nothing (owner ruling 2026-09-17). The card fits
       its own series rather than reading the export envelope, so it calls the cross module's census
       over the same list. An absent census prints nothing: a claim about the clock needs a
       measurement of the clock. */
    /* 🔴 F1 (Shrike ABS-gate 935) · THE CENSUS READS THE FITTED LIST, not every session. The slope
       above fits `weightedList`, and a census over `list` counted sessions the fit never saw, while
       the sentence below attributes the refusal to the slope. The caption names the sessions that
       left the weighted fit separately, so the two counts no longer overlap. */
    const _tc = window.PPGCross && window.PPGCross.timingCensus ? window.PPGCross.timingCensus(weightedList) : null;
    const _tcRefused =
      _tc && _tc.axisRefused
        ? ` · <b>${_tc.axisRefused} of ${_tc.items}</b> sessions carry a host axis that refused, so the slope is unqualified for them (${_tc.refusedDates.filter(Boolean).join(', ') || 'no date was readable'})`
        : '';
    const _tcNoTb =
      _tc && _tc.noTimebase
        ? ` · <b>${_tc.noTimebase} of ${_tc.items}</b> sessions carry no second timebase at all, so the slope is unqualified for them (${_tc.noTimebaseDates.filter(Boolean).join(', ') || 'no date was readable'})`
        : '';
    const _tcUnread = _tc && _tc.unknownSource ? ` · ${_tc.unknownSource} of ${_tc.items} sessions carry no timing verdict to read` : '';
    const _tcNote = _tc && _tc.basis ? ` · the slope rides each session's <b>host</b> stamp (<code>${_tc.basis}</code>)${_tcRefused}${_tcNoTb}${_tcUnread}` : '';
    const noDate = list.filter((s) => !Number.isFinite(s.t0Ms));
    $('crossNightNote').innerHTML =
      `${list.length} sessions over ${_pgNightSpan(list)}. The change each day is the slope of a straight line through the nights. <b>Mann–Kendall</b> (τ, p) tests for a trend. The <b>σ value</b> tells how far the newest recording is from the mean of the recordings before. Each recording has the weight of its usable signal${unweighted ? ` · ${unweighted} of ${list.length} sessions are left out of the trend, because they have no usable signal value` : ''}${noDate.length ? ` · ${noDate.length === 1 ? 'this recording has' : 'these recordings have'} no date: ${noDate.map((s) => (s.fname ? '<code>' + _pgesc(s.fname) + '</code>' : 'no file name')).join(', ')}` : ''}${_tcNote}. ECGDex and OxyDex use the same method.`;
    if ($('sumNights') && window.PPGNight) {
      const dated = list.filter((s) => Number.isFinite(s.t0Ms));
      window.PPGNight.nights({
        n: list.length,
        dates: dated.length ? [_pgDay(dated[0].t0Ms), _pgDay(dated[dated.length - 1].t0Ms)] : [],
        undated: list.length - dated.length,
        asked: metrics.map((m) => m.name || m.label),
        limit: DexKernel.K.Z_HEADLINE,
        facts
      });
    }
  }
  function trendColor(label, good) {
    if (label === 'improving') return UI.COLORS.green;
    if (label === 'declining') return UI.COLORS.red;
    return UI.COLORS.blue;
  }

  // ════════════════════════════════════════════════════════════════════════
  //  EXPORTS
  // ════════════════════════════════════════════════════════════════════════
  // null-safe numeric rounding for exported epoch fields (mirrors ECGDex/GlucoDex round()):
  // kills float noise (42.317480… → 42.32) in JSON/CSV; null/NaN/non-number pass through unchanged.
  function _round(v, d = 2) {
    return v == null || typeof v !== 'number' || !isFinite(v) ? (v == null ? null : v) : +v.toFixed(d);
  }
  /* ONE ROAD — the payload now lives in `ppgdex-dsp.js ppgBuildSummaryExport`, where a committed
     fixture reads the bytes. The app hands over only the app-realm globals the builder must not
     reach for itself. */
  function buildV2(r) {
    return PPGDSP.buildSummaryExport(r, {
      kernel: window.DexKernel || null,
      provenance: window.GangliorProvenance ? GangliorProvenance.stamp() : null
    });
  }
  function exportJSON() {
    const list = sessionsSorted();
    if (!list.length) return;
    // EXPORT-HYGIENE §2/§2.4: recording-anchored, span-aware filename via the shared exportName().
    const _ts = list.map((x) => x.t0Ms).filter((v) => v != null);
    const _aT0 = _ts.length ? Math.min.apply(null, _ts) : null;
    const _aSpan = DexExport.seriesDays(_ts);
    let payload;
    if (list.length === 1) {
      payload = buildV2(list[0]);
    } else {
      /* ONE ROAD — `ppgdex-dsp.js ppgBuildSeriesExport` builds the envelope and maps the
         per-session builder over the SAME sorted list. It also reads ONE `generated` stamp, where
         this road read two, so a call across a millisecond boundary can no longer publish two
         stamps for one file. `crossNight` stays an app computation: it reads the app's envelope
         builder, which the DSP realm does not carry. */
      payload = PPGDSP.buildSeriesExport(list, {
        kernel: window.DexKernel || null,
        provenance: window.GangliorProvenance ? GangliorProvenance.stamp() : null,
        crossNight: buildCrossNightEnvelope(list)
      });
    }
    download(
      JSON.stringify(payload, null, 2),
      exportName({ node: 'PpgDex', t0Ms: _aT0, kind: list.length > 1 ? 'series' : 'summary', ext: 'json', spanDays: _aSpan }),
      'application/json;charset=utf-8'
    );
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  SELF-INGEST review mode (SELF-INGEST-FOLLOWUPS · PpgDex pass, export-inert)
  //  A dropped PpgDex OWN node-export → a faithful clinical VIEW from the stored
  //  hrv/quality summary + events. No recompute, no re-stamp; the optical waveform,
  //  LED-agreement ribbon + per-beat Poincaré are greyed (raw not carried).
  // ═══════════════════════════════════════════════════════════════════════
  function _pgesc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function _pgD(tMs) {
    if (tMs == null) return '\u2014';
    var d = new Date(tMs);
    return d.getUTCFullYear() + '-' + ('0' + (d.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + d.getUTCDate()).slice(-2);
  }
  function _pgFmtGen(g) {
    if (!g) return '';
    try {
      return String(g).replace('T', ' ').replace(/\..*$/, '').replace(/Z$/, ' UTC');
    } catch {
      return String(g);
    }
  }
  function _ppgInjectReviewCSS() {
    if (typeof document === 'undefined' || document.getElementById('ppg-selfingest-css')) return;
    var css =
      '' +
      '#ppgReviewCard{margin:0 0 22px}' +
      '.pgrv-banner{display:flex;flex-wrap:wrap;align-items:center;gap:10px 16px;margin:0 0 18px;padding:13px 18px;border-radius:12px;background:rgba(245,158,11,.08);border:1px solid rgba(245,158,11,.28);font-size:13px;color:var(--text2,#9FB0C3);line-height:1.5}' +
      '.pgrv-tag{display:inline-flex;align-items:center;gap:6px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;font-size:11px;color:var(--amber,#F59E0B)}' +
      '.pgrv-dot{width:8px;height:8px;border-radius:50%;background:var(--amber,#F59E0B)}' +
      '.pgrv-meta code{font-family:ui-monospace,monospace;color:var(--text2,#9FB0C3)}' +
      '.pgrv-spacer{flex:1 1 auto}' +
      '.pgrv-print{display:inline-flex;align-items:center;gap:7px;cursor:pointer;padding:8px 15px;border-radius:9px;border:1px solid rgba(61,224,208,.4);background:rgba(61,224,208,.12);color:var(--teal,#3DE0D0);font-size:12.5px;font-weight:700}' +
      '.pgrv-card{padding:24px 26px;border-radius:14px;background:var(--surface,#10151D);border:1px solid var(--border,#1f2e45)}' +
      '.pgrv-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:6px 14px;padding-bottom:14px;margin-bottom:16px;border-bottom:1px solid var(--border,#1f2e45)}' +
      '.pgrv-title{font-size:19px;font-weight:800;color:var(--text,#E6EDF5)}' +
      '.pgrv-sub{font-size:13px;color:var(--text3,#5E7187)}' +
      '.pgrv-sec{font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--text3,#5E7187);margin:18px 0 9px}' +
      '.pgrv-imp{font-size:14px;line-height:1.55;color:var(--text2,#9FB0C3)}' +
      '.pgrv-kpis{display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:10px}' +
      '.pgrv-kpi{padding:12px 14px;border-radius:10px;background:var(--surface2,#0C0F15);border:1px solid var(--border,#1f2e45)}' +
      '.pgrv-kpi .k-lab{font-size:11px;color:var(--text3,#5E7187);margin-bottom:5px}' +
      '.pgrv-kpi .k-val{font-size:21px;font-weight:800;color:var(--text,#E6EDF5)}' +
      '.pgrv-kpi .k-sub{font-size:10.5px;color:var(--text3,#5E7187);margin-top:3px}' +
      '.pgrv-tl{display:flex;flex-direction:column;border:1px solid var(--border,#1f2e45);border-radius:10px;overflow:hidden}' +
      '.pgrv-tlrow{display:grid;grid-template-columns:110px 1fr auto;align-items:center;gap:10px;padding:8px 13px;font-size:12.5px;border-top:1px solid var(--border,#1f2e45)}' +
      '.pgrv-tlrow:first-child{border-top:none}' +
      '.pgrv-tlrow .tl-t{font-family:ui-monospace,monospace;color:var(--text3,#5E7187);font-size:12px}' +
      '.pgrv-none{font-size:13px;color:var(--text3,#5E7187);font-style:italic;padding:6px 2px}' +
      '.pgrv-greyed{border:1px dashed var(--border,#1f2e45);border-radius:12px;padding:20px;margin-top:4px;background:repeating-linear-gradient(135deg,rgba(255,255,255,.012) 0 10px,transparent 10px 20px);color:var(--text3,#5E7187);font-size:12.5px;text-align:center}' +
      '.pgrv-greyed strong{display:block;color:var(--text2,#9FB0C3);font-size:13px;margin-bottom:4px}' +
      '.pgrv-disc{margin-top:20px;padding-top:14px;border-top:1px solid var(--border,#1f2e45);font-size:11px;line-height:1.55;color:var(--text3,#5E7187)}' +
      '.pgrv-disc .dxl{font-weight:700;color:var(--text2,#9FB0C3)}' +
      '@media print{body > *:not(#ppgReviewCard){display:none !important} #ppgReviewCard .pgrv-print{display:none !important}}';
    var st = document.createElement('style');
    st.id = 'ppg-selfingest-css';
    st.textContent = css;
    (document.head || document.documentElement).appendChild(st);
  }
  function ppgReviewTimeline(events, t0Ms) {
    var evs = Array.isArray(events) ? events.slice() : [];
    if (!evs.length) return '<div class="pgrv-none">No scored events in this export.</div>';
    /* ∅ §6 — a `t`-only event has no `tMs`, and the former key read that absence as 1970-01-01, so
       an unplaceable event LED this timeline. `t0Ms` is the export's `recording.startEpochMs` and
       trails the existing parameter. The shared key sorts an unplaceable event last. */
    evs = DexClock.sortEventsByClock(evs, t0Ms);
    var nm = function (e) {
      var i = e.impulse || 'event';
      if (i === 'autonomic_surge') return 'Autonomic surge';
      if (i === 'hrv_drop') return 'HRV drop';
      if (i === 'motion_artifact_segment') return 'Motion artifact';
      return i;
    };
    var h =
      '<div class="pgrv-tl">' +
      '<div class="pgrv-tlrow"><span class="tl-t">time</span><span>event</span><span class="tl-t">' +
      _pgColDisc(_PG_CONF_CITE) +
      'conf</span></div>' +
      evs
        .slice(0, 40)
        .map(function (e) {
          return (
            '<div class="pgrv-tlrow"><span class="tl-t">' +
            _pgesc(_pgD(e.tMs) + ' ' + (e.t || '')) +
            '</span><span>' +
            _pgesc(nm(e)) +
            '</span><span class="tl-t">conf ' +
            _pgesc(e.conf != null ? e.conf : '\u2014') +
            '</span></div>'
          );
        })
        .join('') +
      '</div>';
    if (evs.length > 40) h += '<div class="pgrv-none">+ ' + (evs.length - 40) + ' more events</div>';
    return h;
  }
  function ppgReviewView(review) {
    var rec = review.recording || {},
      hrv = review.hrv || {},
      t = hrv.time || {},
      fq = hrv.frequency || {},
      q = review.quality || {};
    var prov = review.provenance || {},
      bh = prov.buildHash || (review.derivedFrom && review.derivedFrom.buildHash) || null,
      gen = _pgFmtGen(prov.generated || review.generated);
    var nv = function (v, d) {
      return v == null || Number.isNaN(v) ? d || '\u2014' : v;
    };
    /* An export can hold several sessions. The figures are those of the first one, and the events are
       those of all of them, so each part says which sessions it shows. */
    var many = Array.isArray(review.elements) && review.elements.length > 1 ? review.elements.length : null;
    var h =
      '<div class="pgrv-banner" role="status">' +
      '<span class="pgrv-tag"><span class="pgrv-dot"></span>Review mode</span>' +
      '<span>Loaded from export \u00b7 <strong>not recomputed</strong>' +
      (review.scrubbed ? ' \u00b7 <strong>scrubbed for sharing</strong>' : '') +
      '</span>' +
      '<span class="pgrv-meta">' +
      (bh ? 'built <code>' + _pgesc(bh) + '</code>' : 'build unknown') +
      (gen ? ' on <code>' + _pgesc(gen) + '</code>' : '') +
      '</span>' +
      '<span class="pgrv-spacer"></span>' +
      '<button class="pgrv-print" type="button" data-act="print">\ud83d\udda8 Save clinical PDF</button></div>';
    h += '<div class="pgrv-card">';
    h +=
      '<div class="pgrv-head"><span class="pgrv-title">PpgDex \u2014 wrist-PPG review</span>' +
      '<span class="pgrv-sub">' +
      _pgesc(rec.source || 'ppg') +
      (rec.durationMin != null ? ' \u00b7 ' + Math.round(rec.durationMin) + ' min' : '') +
      (rec.beats != null ? ' \u00b7 ' + rec.beats + ' beats' : '') +
      (many ? ' \u00b7 <strong>session 1 of ' + many + '</strong>' : '') +
      '</span></div>';
    h += '<div class="pgrv-sec">Impression</div>';
    h +=
      '<div class="pgrv-imp">Mean HR ' +
      nv(t.hr) +
      ' bpm \u00b7 rMSSD ' +
      nv(t.rmssd) +
      ' ms \u00b7 SDNN, whole record ' +
      nv(t.sdnn) +
      ' ms' +
      (q.analyzablePct != null ? ' \u00b7 analyzable ' + window.PPGProfile.withBeatCount(q.analyzablePct + '%', q) : '') +
      (t.lowConfidence ? ' \u00b7 ⚠ low-confidence HRV' : '') +
      '. Rendered from the export\u2019s stored values \u2014 no waveform recomputation.</div>';
    var kpis = [
      ['Mean HR', nv(t.hr), 'bpm'],
      ['rMSSD', nv(t.rmssd), 'ms'],
      ['SDNN', nv(t.sdnn), 'ms', 'SDNN, whole record'],
      ['pNN50', nv(t.pnn50), '%'],
      ['LF/HF', nv(fq.lfhf), 'ratio'],
      ['Analyzable', nv(q.analyzablePct), q.analyzablePct != null ? window.PPGProfile.withBeatCount('%', q) : '%'],
      ['LED agreement', nv(q.ledAgreementPct), '%'],
      ['Beats', nv(rec.beats), 'count']
    ];
    h +=
      '<div class="pgrv-sec">Key metrics</div><div class="pgrv-kpis">' +
      kpis
        .map(function (k) {
          return (
            '<div class="pgrv-kpi"><div class="k-lab">' +
            (typeof evBadge === 'function' ? evBadge(k[0]) : '') +
            _pgesc(k[3] || k[0]) +
            '</div><div class="k-val">' +
            _pgesc(k[1]) +
            '</div><div class="k-sub">' +
            _pgesc(k[2]) +
            '</div></div>'
          );
        })
        .join('') +
      '</div>';
    h += '<div class="pgrv-sec">Event timeline' + (many ? ', all ' + many + ' sessions' : '') + '</div>' + ppgReviewTimeline(review.events, review.recording && review.recording.startEpochMs);
    h +=
      '<div class="pgrv-sec">Raw signal</div>' +
      '<div class="pgrv-greyed"><strong>Optical waveform, LED-agreement ribbon &amp; Poincaré not included</strong>Raw optical samples are not carried in the export \u2014 review mode shows the derived HRV/quality layer only. Re-run the original *_PPG.txt for the waveform + morphology charts.</div>';
    h +=
      '<div class="pgrv-disc">' +
      (bh ? 'Provenance \u00b7 build <code>' + _pgesc(bh) + '</code>' + (gen ? ' \u00b7 generated ' + _pgesc(gen) : '') : 'Provenance \u00b7 build unknown') +
      '<br><span class="dxl">Tepna \u00b7 not a medical device.</span> Computes PPG/HRV patterns for personal self-quantification; does not diagnose, treat, or monitor any condition.' +
      '</div></div>';
    return h;
  }
  function ppgRenderReview(review) {
    if (typeof document === 'undefined' || !review) return;
    _ppgInjectReviewCSS();
    var host = document.getElementById('ppgReviewCard');
    if (!host) {
      host = document.createElement('section');
      host.id = 'ppgReviewCard';
      var m = document.querySelector('main') || document.body;
      m.insertBefore(host, m.firstChild);
    }
    host.innerHTML = ppgReviewView(review);
    host.style.display = '';
    try {
      window.scrollTo(0, 0);
    } catch {}
  }
  function ppgClearReview() {
    var h = document.getElementById('ppgReviewCard');
    if (h) {
      h.innerHTML = '';
      h.style.display = 'none';
    }
  }
  // F5 (SELF-INGEST-FOLLOWUPS-II): fleet convention — the review renderer is reachable via the node
  // namespace (<Node>.reviewView / .renderReview) so the suite's live review probe (and any global
  // caller) can drive it; the bare names stay IIFE-local.
  try {
    if (typeof window !== 'undefined' && window.PpgDex) {
      window.PpgDex.reviewView = ppgReviewView;
      window.PpgDex.renderReview = ppgRenderReview;
    }
  } catch (_rvx) {}
  /* THE RAW PPG AS EDF+D, for sleep-scoring and signal tools. `edf-writer.js` places each sample at
     t0Ms + relSec * 1000, the host-disciplined axis of the parse, so a dropout is a hole between
     records and never invented samples (§∅). An undated recording refuses: EDF needs a start time. */
  function exportEDF() {
    const src = edfSources[activeKey];
    if (!src) return;
    const out = window.DexEdf.build(window.DexEdf.ppgOptions(src));
    if (!out.ok) {
      showErr(window.DexEdf.refusalText(out.reason));
      return;
    }
    download(out.bytes, 'ppgdex_PPG_' + DSP.fmtDate(src.t0Ms).replace(/-/g, '') + '.edf', 'application/octet-stream');
    showOK(window.DexEdf.doneText(out));
  }
  function exportPPI() {
    const r = allSessions[activeKey];
    if (!r) return;
    /* The row format lives in DSP.buildSelfPPIText, not here — it is the one part of this function
       that carries a CLAIM (which of the Polar columns we actually measured) and the app layer has no
       test lane to hold it to. The four device-telemetry columns are now empty rather than `0;0;1;1`;
       see that function for why a plausible-looking substitute is worse than a blank. */
    const out = DSP.buildSelfPPIText(r);
    // INTEROP file (self-PPI in Polar device .txt format, for the PulseDex handoff) — stays OFF the
    // <Node>_<date>_<kind> scheme (EXPORT-HYGIENE-FOLLOWUPS §4), recording-anchored inline (getUTC* via
    // DSP.fmtDate), like ECGDex's computed-RR / PulseDex's welltory exports.
    download(out, 'ppgdex_selfPPI_' + (r.t0Ms != null ? DSP.fmtDate(r.t0Ms).replace(/-/g, '') : 'session') + '.txt', 'text/plain');
  }
  // ── CSV toolkit ── missing(null/undefined/NaN/±Inf)→blank · real 0 preserved · RFC-4180 + Excel-safe.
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
  function exportCSV() {
    const r = allSessions[activeKey];
    if (!r) return;
    const cols = ['epoch_min', 'beats', 'hr_bpm', 'meanRR_ms', 'rmssd_ms', 'sdnn_ms', 'pnn50_pct', 'lf', 'hf', 'lfhf', 'pi_pct', 'motionIndex'];
    const rows = [cols];
    r.epochs.forEach((e) => {
      rows.push([
        e.tMin,
        e.beats,
        _round(e.hr, 1),
        _round(e.meanRR, 1),
        _round(e.rmssd, 2),
        _round(e.sdnn, 2),
        _round(e.pnn50, 1),
        DSP.ppgEpochBandMs2(e.lf),
        DSP.ppgEpochBandMs2(e.hf),
        _round(e.lfhf, 3),
        _round(e.pi, 2),
        _round(e.motionIndex, 3)
      ]);
    });
    download(csvDoc(rows), exportName({ node: 'PpgDex', t0Ms: r.t0Ms, kind: 'series', ext: 'csv' }), 'text/csv');
  }
  // stampName() REMOVED (EXPORT-HYGIENE-FOLLOWUPS §1): PpgDex node exports (JSON summary/series,
  // ganglior, epochs CSV) now name through the shared dex-export.js exportName(); the lone interop
  // selfPPI .txt inlines its own recording-anchored date (off-scheme by design, §4).

  // ── standardized cross-night envelope (ganglior.crossnight v1.0) ──
  // DELEGATES to PpgDex's shared cross module (ppgdex-cross.js), which now builds the
  // envelope itself via CrossNightEnvelope.build (shape) + PpgDex's local crossNight (math)
  // — ONE source for the helper and the app (CROSS-MODULE-RUNTIME-COVERAGE-FOLLOWUPS §2).
  // PPGCross.crossNightBlock falls back to the legacy flat shape only if the shared builder
  // isn't bundled (it always is in PpgDex.html), so the multi-session export is unchanged.
  function buildCrossNightEnvelope(list) {
    return window.PPGCross.crossNightBlock(list);
  }
  function download(text, name, type) {
    const blob = new Blob([text], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function clearAll() {
    clearRefusal();
    CLEAR_SEQ = VIEW_SEQ = ++SEQ;
    if (window.GangliorProvenance) window.GangliorProvenance.takeBackAll(); // the page holds no file
    _drawn++;
    UI.load.end(null);
    allSessions = {};
    filesOf.clear();
    edfSources = {};
    activeKey = null;
    if (SCOPE) {
      SCOPE = null;
    }
    try {
      localStorage.removeItem('ppgdex_active');
    } catch {}
    document.body.classList.remove('has-data');
    document.body.dataset.source = '';
    if (window.PPGNight) window.PPGNight.clear();
    for (const id of ['cnTiles', 'cnCharts']) if ($(id)) $(id).textContent = '';
    ['scopeSection', 'qualitySection', 'chartsSection', 'morphSection', 'motionSection', 'validationSection', 'gangliorSection', 'tableSection', 'crossNightSection', 'ctxBanner'].forEach((id) => {
      const el = $(id);
      if (el) el.style.display = 'none';
    });
    $('kpiGrid').classList.remove('show');
    $('sessionSwitcher').style.display = 'none';
    $('exportBar').classList.remove('show');
    $('sidebarDataCard').style.display = 'none';
    if (window.PPGProfile) window.PPGProfile.hide();
    const srb = $('sidebarReadinessBadge');
    if (srb) srb.style.display = 'none';
    showPartGap('');
    showOK('Cleared. Drop a Polar Sense PPG session to begin.');
  }

  // ── UI helpers ────────────────────────────────────────────────────────────
  function progressBar(pct, msg) {
    const p = $('prog');
    p.classList.add('show');
    $('progBar').style.width = Math.min(100, pct) + '%';
    if (msg) $('proc').textContent = msg;
  }
  // N3 (PRIVACY-SECURITY-AUDIT-2026-07-13): .textContent, not innerHTML — msg may carry file-derived
  // catch() text (e.message). Matches ECGDex/GlucoDex; kills the F3-class injection sink.
  function showErr(msg) {
    const a = $('alert');
    a.className = 'alert err show';
    a.textContent = '⚠ ' + msg;
    clearTimeout(a._t);
    a._t = setTimeout(() => a.classList.remove('show'), 9000);
  }
  /* PS-2 A5 (Tern batch, decision on board #7) — a refused drop used to leave the earlier session's
     cards on the page with no mark, and its only notice was the 9 s alert. A reader who looked up after
     10 s saw the first file's cards and took them for the second file. The refusal line names each
     refused file and stays above the cards until a drop refuses nothing. The cards stay, because they
     still describe the session the switcher names. .textContent only: a name or a reason is file-derived. */
  function showRefusal(names) {
    if (!names || !names.length) return;
    let el = $('refusalLine');
    if (!el) {
      el = document.createElement('div');
      el.id = 'refusalLine';
      el.setAttribute('role', 'status');
      const anchor = $('dxEmpty') || $('deviceLine');
      if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(el, anchor);
      else document.body.appendChild(el);
    }
    el.className = 'alert err show';
    el.textContent = '⚠ Refused: ' + names.join(', ') + '.' + (Object.keys(allSessions).length ? ' The cards below still show the earlier session, not the refused file.' : ' No session is loaded.');
  }
  function clearRefusal() {
    const el = $('refusalLine');
    if (el) {
      el.className = 'alert';
      el.textContent = '';
    }
  }
  /* The parts that a drop does not hold stay on the page until the next drop. The OK line goes away
     after some seconds, and a new message replaces it. Text only: a file name is not trusted. */
  function partGapText() {
    const el = $('partGapLine');
    return el && el.classList.contains('show') ? el.textContent.replace(/^⚠ /, '') : '';
  }
  function showPartGap(msg) {
    let el = $('partGapLine');
    if (!el) {
      if (!msg) return;
      el = document.createElement('div');
      el.id = 'partGapLine';
      el.setAttribute('role', 'status');
      const anchor = $('alert');
      if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(el, anchor.nextSibling);
      else document.body.appendChild(el);
    }
    el.className = msg ? 'alert err show' : 'alert';
    el.textContent = msg ? '⚠ ' + msg : '';
  }
  function showOK(msg) {
    const a = $('alert');
    a.className = 'alert ok show';
    a.textContent = '✓ ' + msg;
    clearTimeout(a._t);
    a._t = setTimeout(() => a.classList.remove('show'), 5000);
  }

  // ── scope controls ────────────────────────────────────────────────────────
  function zoomIn() {
    if (SCOPE) SCOPE.zoom(0.6);
  }
  function zoomOut() {
    if (SCOPE) SCOPE.zoom(1.6);
  }
  function fitAll() {
    if (SCOPE) SCOPE.fitAll();
  }
  function span(sec) {
    if (SCOPE) SCOPE.setSpanSec(sec);
  }

  // ── wiring ────────────────────────────────────────────────────────────────
  // Synthetic patient generator (shared coherence engine · dex-patient-gen.js).
  // Renders N consecutive nights for one patient as Polar-Sense PPG sessions.
  function genSyntheticPatient() {
    if (!window.DexPatientGen || !window.SYNTH) {
      return;
    }
    const r = DexPatientGen.fromControls('genScenario', 'genDays');
    if (!r) return;
    const files = [];
    // A File the app builds carries its build time as mtime: record it as generated, with its own digest.
    const synthFile = (text, name) => {
      const f = new File([text], name, { type: 'text/plain' });
      if (window.GangliorProvenance) GangliorProvenance.noteInput(f, text, { origin: 'generated' });
      return f;
    };
    r.tls.forEach((tl) => {
      const win = SYNTH.pickWindow(tl);
      const base = 'Polar_Sense_synthetic_' + r.profile + '_' + tl.cfg.date;
      files.push(synthFile(SYNTH.renderPPG(tl, win), base + '_PPG.txt'));
      // Companion device *_PPI.txt — the Polar Sense's own on-board pulse-pulse
      // intervals, so the Pulse-Interval Validation lane has a reference to check
      // PpgDex's self-extracted PPI against. Built from the SAME window's ground-truth
      // RR beats. We add per-interval Gaussian beat-detection noise (σ≈34 ms) so the
      // DEVICE rMSSD lands in the same range as the optically self-detected rMSSD
      // (zero-mean noise leaves the MEAN — the headline agreement — tight at ~96%, but
      // lifts rMSSD to match, closing the 2× beat-to-beat gap the clean truth produced).
      if (typeof SYNTH.buildRR === 'function') {
        const t0Win = tl.t0Ms + win.startRel * 1000,
          t1Win = t0Win + win.lenSec * 1000;
        const beats = (SYNTH.buildRR(tl) || []).filter((b) => b.tMs >= t0Win && b.tMs <= t1Win && isFinite(b.rr));
        if (beats.length >= 3) {
          const gauss = () => {
            let u = 0,
              v = 0;
            while (!u) u = Math.random();
            while (!v) v = Math.random();
            return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
          };
          let ppiTxt = 'Phone Data RX timestamp;PP-interval [ms];error estimate [ms];blocker;contact;contact;hr [bpm]\n';
          for (const b of beats) {
            const noise = 34 * gauss(); // optical beat-detection jitter (zero-mean)
            const ppi = Math.max(300, Math.min(2000, Math.round(b.rr + noise)));
            const ts = new Date(b.tMs).toISOString().replace('Z', '');
            ppiTxt += ts + ';' + ppi + ';' + Math.round(Math.abs(noise)) + ';0;1;1;' + Math.round(60000 / ppi) + '\n';
          }
          files.push(synthFile(ppiTxt, base + '_PPI.txt'));
        }
      }
    });
    loadFiles(files);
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
  function init() {
    if (window.PPGProfile)
      window.PPGProfile.init(() => {
        if (activeKey && allSessions[activeKey]) renderSession(allSessions[activeKey]);
      });
    const fileInput = $('fileInput'),
      drop = $('dropZone');
    $('loadBtn').addEventListener('click', (e) => {
      e.stopPropagation();
      fileInput.click();
    });
    const addBtn = $('addBtn');
    if (addBtn)
      addBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        fileInput.click();
      });
    fileInput.addEventListener('change', (e) => {
      loadFiles(e.target.files);
      e.target.value = '';
    });
    {
      const gb = $('genBtn');
      if (gb)
        gb.addEventListener('click', (e) => {
          e.stopPropagation();
          genSyntheticPatient();
        });
      if (location.hash === '#demo') setTimeout(openDemo, 200);
    }
    if (drop) {
      ['dragenter', 'dragover'].forEach((ev) =>
        drop.addEventListener(ev, (e) => {
          e.preventDefault();
          drop.classList.add('drag');
        })
      );
      ['dragleave', 'drop'].forEach((ev) =>
        drop.addEventListener(ev, (e) => {
          e.preventDefault();
          if (ev === 'drop' || e.target === drop) drop.classList.remove('drag');
        })
      );
      drop.addEventListener('drop', (e) => {
        const dt = e.dataTransfer;
        if (dt && dt.files && dt.files.length) loadFiles(dt.files);
      });
      drop.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        fileInput.click();
      });
    }
    // whole-window drag-drop
    ['dragover', 'drop'].forEach((ev) =>
      window.addEventListener(ev, (e) => {
        if (e.target.closest && e.target.closest('input')) return;
        e.preventDefault();
      })
    );
    window.addEventListener('drop', (e) => {
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length && !e.target.closest('#dropZone')) {
        loadFiles(e.dataTransfer.files);
      }
    });

    $('btnExportJSON').addEventListener('click', exportJSON);
    $('btnExportPPI').addEventListener('click', exportPPI);
    $('btnExportEDF').addEventListener('click', exportEDF);
    $('btnExportCSV').addEventListener('click', exportCSV);
    $('btnClear').addEventListener('click', clearAll);
    $('zoomIn').addEventListener('click', zoomIn);
    $('zoomOut').addEventListener('click', zoomOut);
    $('fitAll').addEventListener('click', fitAll);
    document.querySelectorAll('[data-span]').forEach((b) => b.addEventListener('click', () => span(+b.getAttribute('data-span'))));
    // Section-header evidence badges: raw waveform = directly measured signal; Ganglior
    // events are detected straight off that measured signal (conf = SQI × motion gate).
    // Routed through MetricRegistry.badge so the disc stays single-sourced (no hardcoded CSS).
    if (window.MetricRegistry) {
      const wf = document.querySelector('#scopeSection .section-title');
      if (wf && !wf.querySelector('.ev')) wf.insertAdjacentHTML('beforeend', ' ' + MetricRegistry.badge('measured', 'Raw optical PPG waveform — direct sensor signal'));
      const ge = document.querySelector('#gangliorSection .section-title');
      if (ge && !ge.querySelector('.ev')) {
        const note = ge.querySelector('.st-note');
        const b = MetricRegistry.badge('measured', 'Events detected directly off the measured signal · conf = SQI × motion gate');
        if (note) note.insertAdjacentHTML('beforebegin', b + ' ');
        else ge.insertAdjacentHTML('beforeend', ' ' + b);
      }
    }
  }
  // Event-delegation actions (CSP strict script-src — dex-actions.js). `print` is a DexActions
  // builtin; the profile toggle is a PpgDex global (ppgdex-profile.js).
  if (window.DexActions)
    DexActions.registerAll({
      ppgProfileToggle: function () {
        ppgProfileToggle();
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
