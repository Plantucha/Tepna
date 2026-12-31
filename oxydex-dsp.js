/* ════ OxyDex · DSP & METRICS — OXYDSP (oxydex-dsp.js) ──────────────────────────────────────────────────
   The whole analysis engine: CONFIG/allNights, file ingest + parsing
   (parseCSV/parseJSONL/processNight; summary-CSV is export-only), artifact cleaning, and
   every metric tier (night extras, rolling, pattern scores, DFA/FFT/entropy,
   composites, literature scores, VO₂max/BP/Karvonen, JSONL import, helpers).
   Plain global script — shares page scope with the other oxydex-*.js files,
   exactly as in the original single-script monolith. No behavior change.
   Load order: oxydex-util → oxydex-profile → oxydex-dsp → oxydex-render → oxydex-app.
   ════════════════════════════════════════════════════════════════════════ */

/* ── NSRR DATA ACKNOWLEDGEMENT (data access and use agreement §11, §16) ───────────────────────
   Where this file names an SHHS-measured number: the Sleep Heart Health Study data were obtained
   through the National Sleep Research Resource (NSRR) under its data access and use agreement.
   Publications and presentations of those numbers carry the line
   "NSRR R24 HL114473: NHLBI National Sleep Research Resource" and cite the SHHS references listed
   on its NSRR page. Results of the analysis may be published; no part or excerpt of the Data
   appears here.
     · Quan SF, Howard BV, Iber C, et al. The Sleep Heart Health Study: design, rationale, and
       methods. Sleep. 1997;20(12):1077–85. doi:10.1093/sleep/20.12.1077
     · Zhang GQ, Cui L, Mueller R, et al. The National Sleep Research Resource: towards a sleep
       data commons. J Am Med Inform Assoc. 2018;25(10):1351–1358. doi:10.1093/jamia/ocy064
   Clause source: the signed agreement, §11 and §16. Cohort page: `docs/SHHS-COHORT-REFERENCE.md`. */

// ═══════════════════════════════════════════════════════════════════════
// OxyDex — Nocturnal Oximetry Analyzer  v1.0.0  ·  Tepna
// ═══════════════════════════════════════════════════════════════════════
// Open-source sleep oximetry analysis tool.
// Processes raw 1Hz SpO2 / HR / Motion CSV data from O2Ring and
// compatible pulse oximeters (Wellue, ViATOM, and generic CSV format).
//
// Features:
//   • 75+ derived metrics across SpO2, HR, HRV, motion, and coupling
//   • Fully client-side — no server, no data upload, no accounts
//   • Multi-night longitudinal tracking and trend analysis
//   • JSONL export for downstream analysis
//   • Works offline after first load
//
// Copyright 2026 Michal Planicka
// SPDX-License-Identifier: Apache-2.0
// Licensed under the Apache License, Version 2.0 (the "License"); you may not
// use this file except in compliance with the License. See the LICENSE and
// NOTICE files at the project root, or http://www.apache.org/licenses/LICENSE-2.0
// Source  : https://github.com/Plantucha/OxyDex
//
// Contributing: PRs welcome.
// Issues      : Please report bugs via GitHub Issues.
//
// Changelog: moved to docs-archive/oxydex-dsp-changelog.md (git is the source of truth).
//            See `git log -- oxydex-dsp.js` for changes after that snapshot.
// ═══════════════════════════════════════════════════════════════════════

// ═══════════════════════════════════════════════════════════════════════
/* ════ NAMESPACED BUILD (SIGNAL-ADAPTER-FOLLOWUPS §3) — see pulsedex-dsp.js head.
   IIFE-wrapped so the bare helpers (parseCSV, parseTimestamp, processNight, the
   compute* metric family …) stay closure-local and don't collide when the
   Unifier/OverDex co-load all DSPs in one realm (root.__DEX_NAMESPACED__ set → no
   bare spray, only root.OxyDex). App back-compat: bare re-export below when the
   flag is unset; mutable cross-file state (allNights, written by oxydex-app.js) is
   accessor-proxied. The top-level #fileInput/#uploadArea wiring stays guarded by
   its existing `if(_fi)`/`if(ua)` checks, so it no-ops in the co-load realm (the
   Unifier/OverDex pages carry neither element). */
(function (root) {
  window.UP = window.UP || {};

  /* ── DSP→UI hooks (ESM-MIGRATION-FOLLOWUPS-II item 3 — dependency injection) ────────────────────
     oxydex-dsp used to reach UP into its co-loaded UI siblings as bare page globals: setStatus/
     setProgress/renderAll/showError (side-effects, in the handleFiles upload path) and upVO2category
     (a VO₂ classifier in oxydex-profile.js, typeof-guarded). Those bare reach-ins are why
     oxydex-globals.d.ts declared them. Now the UI modules INJECT their implementations via
     OxyDex.setHooks({…}); the DSP calls `_ui.x(…)` only. Defaults are HEADLESS-SAFE and reproduce the
     pre-DI headless path EXACTLY (upVO2category→null, matching the old typeof-guard; the rest no-op) —
     none is in the compute() golden path, so the export is byte-identical. The oxydex-util helpers
     (safeStyle/safeSet/safeEl/escHTML/computeCeilingBaselineArr) are NOT reach-ins — they are the
     node's own util dependency (gate-accepted) and stay. */
  var _ui = /** @type {any} */ ({
    setStatus: function (_msg) {},
    setProgress: function (_pct) {},
    renderAll: function () {},
    showError: function (_msg) {},
    upVO2category: function (_vo2) {
      return null;
    },
    /* The limits of the shared profile (DexProfile.limits) and "did the user enter the age". Null headless:
       no profile, so no limit and no claim about who gave the age. */
    profileLimits: function () {
      return null;
    },
    ageGiven: function () {
      return null;
    },
    /* A batch of files starts, before anything of the batch before it is dropped. */
    batchStart: function (_files) {},
    /* How one file is read. The page reads them one after the other, so that its ring moves and Stop works. */
    readFile: function (f) {
      return readFile(f);
    }
  });
  function setHooks(h) {
    if (h) for (var k in _ui) if (typeof h[k] === 'function') _ui[k] = h[k];
  }
  /* The counterpart to setHooks, so an installed hook can be UNDONE exactly — see the longer note
     in hrvdex-dsp.js. Returns a SHALLOW COPY, never `_ui` itself. Additive; nothing else reads it.
     (MUTATION-PROGRAM-FOLLOWUPS §9.4) */
  function getHooks() {
    var out = {};
    for (var gk in _ui) out[gk] = _ui[gk];
    return out;
  }

  // CONFIG
  // ═══════════════════════════════════════════
  // CFG — OxyDex-LOCAL constants. The kernel-constants (DexKernel.K) migration audit
  // (DEX-EVENT-UNIFY-AND-CSV-BRIEF §4 C2) classified every entry below: NONE is a cross-fleet
  // physiology threshold, so by design they stay here, OUT of DexKernel.K. They are SpO2-signal-only
  // oscillation params (no other node consumes SpO2) + an O2Ring-S firmware device quirk — none is
  // read by any shared cross-night/fusion code, and moving them into the kernel would bump
  // KERNEL_HASH (re-bundling all 8 nodes + regenerating every fixture) for zero cross-node benefit.
  // The genuinely shared thresholds already live in DexKernel.K (P8/KERNEL-BUILD pass); the
  // cross-node RR/Malik bounds (ECG/Pulse 300/2200/0.20 vs PPG 300/2000/0.30) are intentionally
  // per-signal (see ppgdex-dsp.js + DEX-DSP-AUDIT-BEATS-ARTIFACT.md) and likewise stay node-local.
  var CFG = {
    HR_SPIKE_MIN_PEAK: 75, // node-local: sensitivity floor of OxyDex's oximeter-pulse arousal/spike detector (no other node detects HR "spikes")
    /* Physiologic ceiling on 1 s cardiac acceleration, applied at the SPIKE level as a backstop behind
       HR_ARTIFACT_JUMP/_SOFT above (which clean the impossible SAMPLES first). Same value as _SOFT on
       purpose — the physiology is identical; what differs is that this one is NOT gated on clock
       position, so it also catches an artifact that drifted off the hour. Measured over 37 O2Ring
       nights: genuine arousals peak at 7 BPM/s, artifact onsets run 15-56, so this separates them with
       >2x headroom and zero false rejections on the post-firmware-fix control.
       See detectSpikes + O2RING-HOURLY-HR-ARTIFACT-2026-08-02-BRIEF. */
    HR_SPIKE_MAX_PHYSIOLOGIC_RISE: 15, // BPM per 1 s sample
    SPIKE_COOLDOWN_SEC: 30, // node-local: spike-detector refractory window (algorithmic, not a physiology grade)
    SPO2_OSC_THRESHOLD: 95, // node-local: SpO2 oscillation crossing level — SpO2 is an OxyDex-only signal; not referenced by any cross-node/fusion logic
    OSC_WINDOW_SEC: 300, // node-local: 5-min oscillation-analysis window (algorithmic)
    OSC_FLAG_CROSSINGS: 6, // node-local: min 95%-crossings to flag a periodic-breathing window (detector tuning)
    // OXYDEX-PB-DETECTOR §2 — the periodicity gate. These constants ARE the detector's spec; §2.3
    // measured each against the adversarial twins, so none is a free knob to retune against a corpus
    // episode count (that is the tuning the brief's §5 forbids).
    PB_BASELINE_WIN_SEC: 181, // rolling-median baseline, ~1.4x the 130 s ceiling so one cycle cannot flatten it
    PB_CYCLE_MIN_SEC: 40, // §2.1 SETTLED: AASM's FLOOR (Berry 2012) — not the low end of a 40-90 window
    PB_CYCLE_MAX_SEC: 130, // §2.1 SETTLED: ~mean+2SD of the worst-LVEF group's 86+/-23 s (Wedewardt 2010)
    // §2 criterion 3, counted on DISJOINT pairs (§2.2). AASM's floor is >= 3 consecutive events, and
    // this is deliberately ONE HIGHER. AASM scores central apneas/hypopneas from airflow on a PSG; this
    // estimator sees SpO2 crossings from a wrist oximeter, which is the noisier instrument. At 3 the
    // measured false-positive rate on the aperiodic twin is 5/40 seeds — a random dip train contains a
    // chance run of three similar gaps. At 4 it is 0/40, with true positives unchanged at 40/40 for
    // both 0 s and +/-10 s cycle jitter. The extra cycle costs no sensitivity and is not free-tuned.
    PB_MIN_CYCLES: 4,
    PB_MIN_AMP: 2, // %SpO2 peak-to-trough; stops 1 Hz integer dither reading as an oscillation
    PB_MAX_CYCLE_CV: 0.13, // §2.3 criterion 4 (REGULARITY): rejects 0/40 red-noise seeds (min CV 0.147), accepts 40/40 PB to +/-10 s jitter (max CV 0.111)
    // O2Ring-S FIRMWARE DEVICE QUIRK — confirmed by Wellue engineering (May 2026, SN 2592302100,
    // fw 1.0.5.0): a timer-driven routine at the top of each clock hour injects a +21–25 BPM step in
    // ONE 1-s sample (SpO2 flat, motion zero), within ±60 s of the hour. Genuinely O2Ring-local —
    // never a kernel constant; no other device/node exhibits it.
    HR_ARTIFACT_JUMP: 20, // node-local: BPM jump in 1 sample — always artifact (physiologically impossible)
    HR_ARTIFACT_JUMP_SOFT: 15, // node-local: BPM jump in 1 sample within ±2min of a clock hour — clock-aligned O2Ring artifact
    /* The ring's own rate doubles for some seconds (nullDoubledPulse below). Bounds measured over 180
       days of raw O2Ring files, shape only: of 143 still-finger bursts at a clock hour in the two fault
       periods these keep 109; in every other month they match 4 events. 8 sits one above the fastest
       genuine arousal this device reported (7 BPM/s, O2RING-HOURLY-HR-ARTIFACT-2026-08-02 §5). */
    HR_DOUBLED_MIN_RISE: 8, // BPM per 1 s sample
    HR_DOUBLED_MIN_RATIO: 1.5, // peak / the rate before it; the ring smooths, so a short doubling peaks below 2
    HR_DOUBLED_MAX_RATIO: 2.3,
    HR_DOUBLED_MAX_SEC: 90, // a longer excursion is not this fault
    HR_ARTIFACT_MAX_RUN_SEC: 60, // node-local: cap (seconds, ≈samples at O2Ring's ~1 Hz) on how long
    // cleanArtifactHR keeps clamping toward one anchor before giving up on
    // it — see cleanArtifactHR below (OXYDEX-HR-ARTIFACT-RUNAWAY-FIX). A
    // real artifact resolves in seconds; this bounds the blast radius of a
    // bad anchor to ~1 min instead of the rest of the recording.
    // OXYDEX-HR-ARTIFACT-RUNAWAY-FIX Fix 2 (2026-07-03) — device warm-up / cool-down PLACEHOLDER trim.
    // The O2Ring emits a byte-frozen (SpO2,HR) block — observed SpO2 84 / HR 100 — for the seconds
    // before the finger/ear clip gets an optical perfusion lock, then the real signal appears with an
    // abrupt lock-on step. That placeholder seeded BOTH the runaway HR clamp AND a false critical
    // minSpo2. Trim is ADAPTIVE (per-night length; 0 / 8 / 25 s observed) + CONSERVATIVE (see
    // trimSensorWarmup). Node-local: no other device/node exhibits this placeholder.
    WARMUP_MIN_SEC: 5, // shortest frozen edge-run to treat as warm-up (≈samples @1 Hz); a 2–3 s flat is normal real signal → kept
    WARMUP_MAX_SEC: 300, // never trim more than 5 min of edge as warm-up (safety cap)
    WARMUP_SPO2_STEP: 4, // min abrupt SpO2 step at the perfusion-lock boundary confirming the frozen run was a placeholder (OR'd with |ΔHR|≥HR_ARTIFACT_JUMP)
    // OXYDEX-NADIR-HONESTY (RUNAWAY-FIX-FOLLOWUPS §1/§2) — the headline nadir (minSpo2 / SPO2_CRITICAL_DIP /
    // impression) ignores non-physiological lows: an opening perfusion-settling RAMP (§1) + self-gated
    // ARTIFACT desaturations (§2, the tested SELFGATE verdict). Node-local; SpO2 is an OxyDex-only signal.
    NADIR_RAMP_START_MAX: 88, // opening qualifies as a settling ramp only if the FIRST sample is ≤ this
    NADIR_RAMP_RECOVER: 90, // …and it climbs to ≥ this (a normal plateau)
    NADIR_RAMP_MAX_SEC: 120 // …within this many SECONDS of the first sample, measured on rows[].tMs (else it is real low SpO2, not sensor settling)
  };

  var APP_VERSION = 'v1.0.0';

  var allNights = {};

  // ═══════════════════════════════════════════
  // FILE HANDLING
  // ═══════════════════════════════════════════
  var _fi = document.getElementById('fileInput');
  if (_fi) {
    // 'change' fires on desktop; 'input' is more reliable on Android Chrome
    var _lastFileSelect = 0;
    function _onFileSelect(e) {
      var now = Date.now();
      if (now - _lastFileSelect < 500) return;
      _lastFileSelect = now;
      var files = Array.from(e.target.files || (e.target && e.target.files) || []);
      if (files.length) {
        handleFiles(files);
      }
    }
    _fi.addEventListener('change', _onFileSelect);
    _fi.addEventListener('input', _onFileSelect); // Android backup
  }
  var ua = document.getElementById('uploadArea');
  if (ua) {
    // Phase-9: guard so oxydex-dsp.js loads headless (isolation host has no #uploadArea — SIGNAL-ADAPTER-FOLLOWUPS §4)
    ua.addEventListener('dragover', function (e) {
      e.preventDefault();
      /** @type {HTMLElement} */ (ua).classList.add('drag');
    });
    ua.addEventListener('dragleave', function () {
      /** @type {HTMLElement} */ (ua).classList.remove('drag');
    });
    ua.addEventListener('drop', function (e) {
      e.preventDefault();
      /** @type {HTMLElement} */ (ua).classList.remove('drag');
      var files = Array.from(/** @type {any} */ (e.dataTransfer).files || []);
      if (files.length) handleFiles(files);
    });
  }

  // ═══════════════════════════════════════════
  // O2RING NATIVE BINARY (.bin / renamed .txt)
  // ═══════════════════════════════════════════
  // The O2Ring stores its recording as a compact binary: a 10-byte header
  // (01 03 00 00 00 00 00 00 04 00) followed by one 3-byte record PER SECOND —
  // [SpO2, PulseRate, Motion]. An 'ff ff xx' record holds no reading; `_o2RingDataEnd`
  // says whether it is a gap or the end of the data. This holds the SAME 1Hz data the device's CSV export contains (no
  // extra optical/PPG waveform). We decode it to the standard O2Ring CSV text and
  // hand it to parseCSV() so every downstream metric is computed identically.
  function isO2RingBin(bytes) {
    if (!bytes || bytes.length < 40) return false;
    if (bytes[0] !== 0x01 || bytes[1] !== 0x03) return false; // signature
    for (var i = 2; i <= 7; i++) {
      if (bytes[i] !== 0x00) return false;
    }
    if (bytes[8] !== 0x04 || bytes[9] !== 0x00) return false;
    return true;
  }
  function _o2p2(n) {
    return n < 10 ? '0' + n : '' + n;
  }

  /* ════ CANONICAL CLOCK · CLOCK-UNIFY (duplicated locally per app) ═══════════
   tMs = floating wall-clock ms: the recording's LOCAL civil time encoded as if
   it were UTC. ALWAYS read back via getUTC* getters. Viewer-timezone-independent.
   parseTimestamp(raw,opts) → { tMs, offsetMin } | null. See CLOCK-UNIFY-BRIEF.md §1. */
  /* ── §1 CLOCK CONTRACT — single-sourced in clock.js (A5, owner-ratified 2026-07-03;
   OWN-THE-BUILD-FOLLOWUPS §3). The former verbatim mirror block lived here; clock.js now
   carries THE canonical tzOffset + _ckP2/_ckNumEpoch/_ckZoneMin/_ckDMY + parseTimestamp and
   loads BEFORE this file in every
   host + bundle (dex-coload.js / *.src.html). Local aliases keep every internal call site
   and the back-compat re-export tail byte-compatible. ── */
  var tzOffset = DexClock.tzOffset,
    _ckP2 = DexClock._ckP2,
    _ckNumEpoch = DexClock._ckNumEpoch,
    _ckZoneMin = DexClock._ckZoneMin,
    _ckDMY = DexClock._ckDMY,
    parseTimestamp = DexClock.parseTimestamp,
    fileStamp = DexClock.fileStamp;
  /* CLOCK-SEAM TRIPWIRE (clock-seam.js; Clock Contract §7, DEVICE-TIME-HANDLING-2026-10-29 §U3).
     OxyDex detected no clock step until this unit, so a ring whose RTC jumped mid-night reached the
     metrics as signal. Delegated by name, the way DexClock already is. */
  /* ⚠️ ABSENCE-TOLERANT ON PURPOSE, AND NOT SILENTLY. Every bundle carrying this DSP inlines
     `clock-seam.js`; a tool's `vm` realm may not. About twenty tools build a realm from their own
     module literal, and a hard alias made each one a ReferenceError at load — measured 2026-10-29,
     `cpap-oxy-couple.mjs` exited 1 over an empty root where it had exited 2. §👥.3 warns that a bare
     guard turns that crash into silent disablement, so this fallback REFUSES instead: the scan carries
     `reason:'seam-module-absent'` and the published summary reads `scanned:false` with null counts,
     never a clean zero (§∅). The shape is the one `seamSummary` returns for any refused scan, and a
     suite leg holds the two DSPs' fallbacks identical. */
  var _DexSeamMod = typeof DexSeam !== 'undefined' ? DexSeam : null;
  var _seamAbsentScan = function () {
    return { ok: false, reason: 'seam-module-absent', n: 0, seams: [], dropouts: [], reorders: [], unsettled: [] };
  };
  var _seamAbsentSummary = function (s) {
    return { scanned: false, reason: (s && s.reason) || 'seam-module-absent', seams: null, dropouts: null, barMs: null, forwardDecidable: null };
  };
  var _seamAbsentVerdict = function () {
    return { decided: false, continuous: null, reason: 'seam-module-absent', seams: [] };
  };
  var seamScan = _DexSeamMod ? _DexSeamMod.seamScan : _seamAbsentScan,
    seamSummary = _DexSeamMod ? _DexSeamMod.seamSummary : _seamAbsentSummary,
    seamWindowVerdict = _DexSeamMod ? _DexSeamMod.windowVerdict : _seamAbsentVerdict;
  // Floating-ms date anchor (00:00) for a recording: filename 14-digit date, else
  // file.lastModified (as floating wall-clock), else null. Used for time-only rows.
  /* §F2 (DEEP-AUDIT-III-FOLLOWUPS) — VALIDATE THE COMPONENTS, and ANCHOR the regex. This surfaced as
     the ADJACENT finding when the audit refuted a different claim, so it never reached the punch-list —
     two audit classes, zero tickets. Both defects are real and measured:
       · `Date.UTC` SILENTLY ROLLS out-of-range components (Clock Contract §2.7), so a filename run of
         `20261332999999` (month 13, day 32) produced a night dated 2027-02-01, and `99999999999999`
         produced 10007-06-07. A fabricated instant, from a filename, with no flag.
       · the capture is UNANCHORED (class 12), so on a name carrying an 8-digit device serial the first
         14 consecutive digits found need not be the stamp at all.
     The fix used to live HERE, as a local round-trip check this node wrote for itself, and the comment
     it wrote said where it belonged: `clock.js` already solved this in `_ckMk`. It now lives there, as
     `DexClock.fileStamp` — §4's anchor source (2) with ONE owner, scanning from the right so a 14-digit
     device id loses to the session stamp. This node delegates and keeps its own semantics: midnight of
     the stamp's day, and null when the name carries no readable stamp, which `_o2DateAnchorMs` already
     treats as "date unknown" over an honest, exercised path. The delegation also TIGHTENS the time
     half — a stamp whose clock components are out of range (`20260610999999`) no longer yields its
     date, because a filename that cannot state a time is not evidence of a day either. */
  function _o2DateAnchorMs(fname, file) {
    var fst = fileStamp(fname);
    if (fst) {
      var _sd = new Date(fst.tMs);
      return Date.UTC(_sd.getUTCFullYear(), _sd.getUTCMonth(), _sd.getUTCDate());
    }
    if (file && file.lastModified) {
      var fl = _ckNumEpoch(file.lastModified);
      if (fl) {
        var d = new Date(fl.tMs);
        return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
      }
    }
    return null;
  }
  // Start instant (floating wall-clock ms) for the .bin decoder. The .bin body carries NO absolute
  // time (just 3-byte SpO2/HR/motion records at 1 Hz), so the date can only come from the 14-digit
  // filename stamp or file.lastModified. Neither present ⇒ the date is genuinely UNKNOWN → null
  // (Clock Contract §4). NEVER fabricate now(): that stamped the whole night at the current instant,
  // mis-placing an undated recording in crossnight/fusion at a real, wrong date. (Sibling
  // _o2DateAnchorMs already returns null here — this makes the two symmetric.)
  /* OXS-1 F2 — THE SOURCE TRAVELS WITH THE INSTANT, and the return shape is `{ tMs, source }`.
     A `lastModified` anchor is the moment the file was written or copied, read in the READER's zone.
     So the night's clock is the file's clock, and the night's date key moves with the machine that
     imports it. The caller marked every decoded night `_o2BinSource = true`, which is the
     RTC-auditable population, so a ring-stamped night and a write-time night looked identical. The
     second field is what lets the caller keep them apart. */
  function _o2BinAnchor(fname, file) {
    // Via DexClock.fileStamp, so the stamp this reads is the one the sibling above reads: bounded at a
    // whole token (a bare /(\d{14})/ took the first fourteen digits of a LONGER run) and scanned from
    // the right (a 14-digit device id used to win over the session stamp beside it).
    var fst = fileStamp(fname);
    if (fst) return { tMs: fst.tMs, source: 'filename-stamp' };
    if (file && file.lastModified) {
      var fl = _ckNumEpoch(file.lastModified);
      if (fl) return { tMs: fl.tMs, source: 'file-mtime' };
    }
    return null; // date unknown — do not fabricate (Clock Contract §4)
  }
  /* AND THE OLD NAME KEEPS ITS OLD ANSWER. `_o2BinStartMs` is a shared assertion of the suite: it reads the
     SAME instant as the CSV sibling, to the second. A descriptor return would have moved that contract for
     every caller, so the source rides a second function and this one stays a bare instant or `null`. */
  function _o2BinStartMs(fname, file) {
    var a = _o2BinAnchor(fname, file);
    return a ? a.tMs : null;
  }
  /* FINISHED-WORK-IMPROVEMENTS §A 2a — VERIFY the ring's binary .dat timebase against the host.
     `decodeO2RingBinToCSV` anchors on the 14-digit filename stamp — i.e. the RING RTC, unverified.
     `capture-host/writers.RingClockLogWriter` writes `*_rtclog.csv` per session with rows shaped
     `Phone timestamp;event;rtc_offset_s;battery_state;battery_level;battery_raw2;battery_raw3`.
     If a sidecar is dropped in the batch, DECLARE the verification against it. Never SHIFT time —
     the house rule at `oxydex-dsp.js:3235` (a silent correction becomes an invisible bug). */
  function parseRingClockLog(text) {
    /* ∅ THIS ANSWERED `[]` ON BOTH ROADS, so a night with no ring-clock sidecar and a night whose
       sidecar recorded no clock read arrived at the matcher alike — absence as zero reads, which
       §∅ refuses. An ABSENT text is `null`. A PRESENT, EMPTY one is the named refusal the ruling of
       2026-11-26 (board #9027) gives every sidecar parser in the fleet: `RingClockLogWriter` stamps
       its header on open into a 64 KB buffer, so 0 bytes is a capture that stopped before the first
       flush and the verification is UNMEASURED, never verified against zero reads. A file holding
       its header alone still parses below and answers `[]`, which is a real observation. */
    if (typeof text !== 'string') return null;
    if (!text.trim()) return { err: 'sidecar-empty' };
    var lines = text.split(/\r?\n/);
    var out = [];
    for (var i = 1; i < lines.length; i++) {
      var c = lines[i].split(';');
      if (c.length < 3) continue;
      var p = parseTimestamp(c[0], {});
      if (!p || !isFinite(p.tMs)) continue;
      /* §∅ — A BLANK OFFSET COLUMN IS ABSENT, NEVER A MEASURED 0 s. `+' '` is 0 and the global
         `isFinite(0)` is true, so a present-but-whitespace third column published `offsetS: 0`:
         a MEASURED RTC offset of exactly zero, which is the strongest timing claim this parser can
         make, from a field that carries no number. Trim before the test, and read the strict
         `Number.isFinite` so no coercion can revive the same zero. A real `0` still parses. */
      var offRaw = typeof c[2] === 'string' ? c[2].trim() : c[2];
      var offS = offRaw !== '' && offRaw != null && Number.isFinite(+offRaw) ? +offRaw : null;
      out.push({ tMs: p.tMs, event: c[1], offsetS: offS });
    }
    return out;
  }
  /* THE RING'S RATE AGAINST THE HOST, FROM ITS CLOCK LOG (SIGNAL-QUALITY-TABLE-2026-11-14 §3d). Each
     `read` row is one anchor: the host stamp and the ring-minus-host offset, so the ring's own clock
     at that instant is the sum of the two. The rate comes from `DexClock.hostAxis` and from nowhere
     else (Clock Contract §7). A `push` sets the ring's clock and a `reset-suspect` marks a clock that
     stepped, so the anchors start after the LAST of either that a read follows.

     TWO REFUSALS ARE PRE-STATED HERE, before any rate was computed. `single-window`: with 21 anchors or
     fewer the axis median covers the whole series and its rate under-reads by a known factor, so no
     rate is published. `unresolved`: the log states its offset to 0.1 s, so a night whose offsets
     hold one value bounds the rate and does not measure it. Both keep the read count and the span.
     THE SIGN is the one `hostAxis` gives: positive means the host gained on the ring, so the ring
     runs slow.
     It DECLARES. No stamp of the night moves. */
  var OXY_RTC_OFFSET_STEP_S = 0.1;
  function _oxyRtcDrift(night, log) {
    /** @type {any} */
    var out = {
      ppm: null,
      reason: null,
      reference: 'host clock, read through the ring clock log',
      anchors: 0,
      spanMs: null,
      resolutionPpm: null,
      ppmEstimator: null,
      ppmUncertainty: null,
      readsBeforeLastSet: 0,
      axis: null
    };
    var st = night && night.stats;
    var t0 = st ? st.startTs : null,
      dur = st ? st.durationMin : null;
    if (typeof t0 !== 'number' || !isFinite(t0) || typeof dur !== 'number' || !isFinite(dur)) {
      out.reason = 'no-span: this night states no recorded span, so no clock read can be placed inside it';
      return out;
    }
    var t1 = t0 + dur * 60000;
    var inside = (log || [])
      .filter(function (e) {
        return e && e.tMs >= t0 && e.tMs <= t1;
      })
      .sort(function (a, b) {
        return a.tMs - b.tMs;
      });
    /* A set that no read follows opens no stretch. The box sets the clock once more when the session
       ends, and that last `push` must not discard the reads of the whole night. */
    var reads = [],
      setPending = false;
    inside.forEach(function (e) {
      if (e.event === 'push' || e.event === 'reset-suspect') setPending = true;
      else if (e.event === 'read' && e.offsetS != null) {
        if (setPending) {
          out.readsBeforeLastSet += reads.length;
          reads = [];
          setPending = false;
        }
        reads.push(e);
      }
    });
    out.anchors = reads.length;
    if (reads.length < 3) {
      out.reason = 'too-few-reads: the ring clock log holds ' + reads.length + ' read(s) inside this recording after its last clock set, and a rate needs three';
      return out;
    }
    var h0 = reads[0].tMs,
      o0 = reads[0].offsetS;
    out.spanMs = reads[reads.length - 1].tMs - h0;
    if (out.spanMs > 0) out.resolutionPpm = (OXY_RTC_OFFSET_STEP_S / (out.spanMs / 1000)) * 1e6;
    var ax =
      typeof DexClock !== 'undefined' && DexClock && DexClock.hostAxis
        ? DexClock.hostAxis(
            reads.map(function (e) {
              var h = e.tMs - h0;
              return { devMs: h + (e.offsetS - o0) * 1000, hostMs: h };
            })
          )
        : null;
    if (!ax) {
      out.reason = 'no-axis: the clock module is absent from this realm, so no rate was computed';
      return out;
    }
    out.ppmEstimator = ax.ppmEstimator || null;
    out.axis = {
      ok: ax.ok === true,
      independent: ax.independent == null ? null : ax.independent,
      deviceDrawn: ax.deviceDrawn == null ? null : ax.deviceDrawn,
      spreadMs: ax.spreadMs == null ? null : ax.spreadMs,
      stability: ax.stability || null
    };
    if (!ax.ok) out.reason = ax.reason || 'the host axis refused and named no reason';
    else if (ax.independent === false)
      out.reason = 'unresolved: the ' + reads.length + ' reads hold one offset to the 0.1 s the log states, so the rate is bounded by the resolution beside it and is not measured';
    else if (ax.ppmEstimator !== 'end-to-end-median') out.reason = 'single-window: ' + reads.length + ' reads sit inside one window of the axis median, and a rate read there is low by a known factor';
    else if (ax.deviceDrawn === true)
      out.reason = 'drawn-axis: most steps between the reads hold one value, so the ring column cannot be told from a synthesised counter and its rate is not published';
    else {
      out.ppm = ax.ppm;
      out.ppmUncertainty = ax.stability && ax.stability.ppmUncertainty != null ? ax.stability.ppmUncertainty : null;
    }
    return out;
  }

  /* MATCH a decoded night against the sidecar rows and DECLARE — never CORRECT — its RTC verdict.
     Contract:
       reset-suspect inside the night's span ⇒ `rtcResetSuspect=true` + verification BLOCKED (a reset's
         offset is unmeasured by definition, so no `timingSource`/`rtcOffsetS` is attached even if
         reads exist alongside it).
       otherwise, the NEAREST `read` event within ±12 h of `t0Ms` becomes the verification anchor —
         `timingSource='device+host-verified'`, `rtcOffsetS=offsetS`, `rtcVerifiedAtMs=event.tMs`.
       no read within ±12 h ⇒ verification silently absent (the export block stays byte-identical
         to the same night decoded without a sidecar). */
  function _o2AttachRtcVerification(night, log) {
    if (!night || !night.stats || !isFinite(night.stats.startTs) || !log || !log.length) return;
    night.rtcDrift = _oxyRtcDrift(night, log);
    var t0 = night.stats.startTs;
    /* API sweep F009 — the global isFinite reads null as 0, so a refused duration shrank the reset
       window to one instant. A refused span has no end, so the reset test reads every row after t0. */
    var durMs = typeof night.stats.durationMin === 'number' && isFinite(night.stats.durationMin) ? night.stats.durationMin * 60000 : Infinity;
    var TOL_MS = 12 * 3600000;
    for (var i = 0; i < log.length; i++) {
      var e = log[i];
      if (e.event === 'reset-suspect' && e.tMs >= t0 && e.tMs <= t0 + durMs) {
        night.rtcResetSuspect = true;
        return;
      }
    }
    var bestR = null,
      bestD = Infinity;
    for (var j = 0; j < log.length; j++) {
      var r = log[j];
      if (r.event !== 'read' || r.offsetS == null) continue;
      var d = Math.abs(r.tMs - t0);
      if (d > TOL_MS) continue;
      if (d < bestD) {
        bestR = r;
        bestD = d;
      }
    }
    if (bestR) {
      night.timingSource = 'device+host-verified';
      night.rtcOffsetS = bestR.offsetS;
      night.rtcVerifiedAtMs = bestR.tMs;
    }
  }

  /* ACQ-EVIDENCE-CONTRACT Phase C — attach the Acquisition Evidence envelope to a night by matching the
     envelope's session_id against the .dat night's source filename stamp. DECLARE, never modify: the
     envelope is surfaced read-only and touches NO science field (contract §4). A night with no matching
     envelope is unchanged (§19 back-compat). */
  function _o2AttachAcqEvidence(night, bag) {
    if (!night || !bag) return;
    var fname = night.fname || '';
    for (var sid in bag) {
      if (!Object.prototype.hasOwnProperty.call(bag, sid)) continue;
      if (sid && fname.indexOf(sid) >= 0) {
        night.acquisitionEvidence = bag[sid];
        return;
      }
    }
  }
  /* WHERE THE SAMPLES OF A STORED RING FILE END (twin of capture-host/parse_dat.py:_end_of_data).
     A finished file ends with a 48-byte trailer, which is not samples. With the trailer present the data
     has a known last byte, so an FF FF record with an SpO₂ reading behind it is one second with no reading,
     and the end is the first FF FF record with no reading behind it. WITHOUT a trailer nothing separates a
     later reading from a damaged trailer: the first FF FF record ends the data, and `unread` counts the
     records behind it that look like readings. */
  function _o2RingDataEnd(bytes) {
    var t = bytes.length - 48;
    var finished = bytes[t + 4] === 0x48 && bytes[t + 5] === 0x12 && bytes[t + 6] === 0x5a && bytes[t + 7] === 0xda;
    var limit = finished ? t : bytes.length;
    var stop = null;
    var unread = 0;
    for (var off = 10; off + 3 <= limit; off += 3) {
      var s = bytes[off];
      if (s >= 50 && s <= 100) {
        if (finished) stop = null;
        else if (stop !== null) unread++;
      } else if (stop === null && s === 0xff && bytes[off + 1] === 0xff) stop = off;
    }
    return { end: stop === null ? limit : stop, unread: unread };
  }
  /* `report` is optional: the decoder writes `unread` on it, because the CSV text has no place for it. */
  function decodeO2RingBinToCSV(bytes, fname, file, report) {
    var _binStart = _o2BinAnchor(fname, file); // { tMs, source }, or null when the date is unknown
    var tMs = _binStart ? _binStart.tMs : null; // floating wall-clock ms
    var dated = tMs != null;
    var relS = 0; // relative seconds from record 0, used when the absolute date is unknown
    var out = ['Time,Oxygen Level,Pulse Rate,Motion'];
    var data = _o2RingDataEnd(bytes);
    if (report) report.unread = data.unread;
    for (var off = 10; off + 3 <= data.end; off += 3) {
      var s = bytes[off],
        h = bytes[off + 1],
        mo = bytes[off + 2];
      var stamp;
      if (dated) {
        // ISO timestamp built from floating ms via UTC getters → parseTimestamp step 3
        // (no zone) re-encodes with Date.UTC(components) → identical tMs to the CSV.
        var t = new Date(tMs);
        stamp = t.getUTCFullYear() + '-' + _o2p2(t.getUTCMonth() + 1) + '-' + _o2p2(t.getUTCDate()) + 'T' + _o2p2(t.getUTCHours()) + ':' + _o2p2(t.getUTCMinutes()) + ':' + _o2p2(t.getUTCSeconds());
        tMs += 1000;
      } else {
        /* Date unknown → emit a time-only HH:MM:SS clock (no fabricated date). OXS-1 F3 — the old
           comment here promised an UNDATED NIGHT, and no such night exists. `_o2BinAnchor` and
           `_o2DateAnchorMs` read the same two sources in the same order, so an undated decode means
           `parseCSV` finds no anchor either, and `clock.js:220` refuses every row of this shape. The
           caller names that refusal `no-date-anchor` rather than reporting a row count. The branch
           stays, because a direct caller may hand the decoder one file and the parser another; what
           it promises is a time-only clock, never a night. */
        stamp = _o2p2(Math.floor(relS / 3600) % 24) + ':' + _o2p2(Math.floor(relS / 60) % 60) + ':' + _o2p2(relS % 60);
        relS += 1;
      }
      // ∅ a second with no reading keeps its time and has blank cells; its third byte is not a motion
      out.push(stamp + (s === 0xff && h === 0xff ? ',,,' : ',' + s + ',' + h + ',' + mo * 2));
    }
    return out.join('\n');
  }

  function handleFiles(files) {
    _ui.batchStart(files);
    safeStyle('errorMsg', 'display', 'none');
    // SELF-INGEST: a fresh load starts NON-review; readFile re-sets window._oxyReview only when an
    // envelope is among the dropped files (renderAll honors it only if every loaded night is from it).
    try {
      window._oxyReview = null;
    } catch (_rv) {}
    // N2 (PRIVACY-SECURITY-AUDIT-2026-07-13): removed a console.log dumping every dropped filename.
    var _rEl = safeEl('results');
    if (!_rEl) return;
    // The nights that are open stay on the page until the new ones are ready.
    var _count = files.length + ' file' + (files.length > 1 ? 's' : '');
    if (!Object.keys(allNights).length) _rEl.innerHTML = '<div class="results-loading">⏳ Reading ' + escHTML(_count) + '…</div>';
    safeStyle('results', 'display', 'block');
    _ui.setProgress(3);

    // Per-file progress tracking
    var completed = 0;
    var total = files.length;

    function onFileComplete() {
      completed++;
      var pct = 5 + Math.round((completed / total) * 75); // 5–80% for parsing
      _ui.setProgress(pct);
      _ui.setStatus('Parsed ' + completed + ' / ' + total + ' file' + (total > 1 ? 's' : '') + '…');
    }

    var promises = files.map(function (f) {
      return _ui.readFile(f).then(function (r) {
        onFileComplete();
        return r;
      });
    });

    Promise.all(promises)
      .then(function (results) {
        _ui.setProgress(85);
        _ui.setStatus('Building analytics…');
        results.filter(Boolean).forEach(function (r) {
          var nightArr = Array.isArray(r) ? r : [r];
          nightArr.forEach(function (night) {
            if (!night || !night.date) return;
            // Duplicate check by startTs (same recording imported twice, possibly
            // under a different filename e.g. .csv vs .csv.xls from Excel)
            if (night.stats && night.stats.startTs) {
              var ts = night.stats.startTs;
              var isDup = Object.values(allNights).some(function (ex) {
                return ex.stats && ex.stats.startTs && Math.abs(ex.stats.startTs - ts) < 30000;
              });
              if (isDup) {
                if (!window._csvParseErrors) window._csvParseErrors = [];
                window._csvParseErrors.push('Skipped duplicate recording: ' + escHTML(night.fname || night.date) + ' — same start time as an already-loaded night.');
                return; // skip
              }
            }
            var key = night.date;
            var suffix = 2;
            while (allNights[key]) {
              key = night.date + '#' + suffix++;
            }
            night.key = key;
            allNights[key] = night;
            window._batchNewNights = (window._batchNewNights || 0) + 1;
          });
        });
        // FINISHED-WORK-IMPROVEMENTS §A 2a — after every file resolves, match each .bin/.dat night
        // against the sidecar bag and declare its RTC verification (or a reset-suspect VETO). Runs
        // BEFORE the empty-batch guard because a batch with only a sidecar and no .bin still exits
        // cleanly (`_o2BinSource` filter → zero matches, nothing attached).
        try {
          var _rtcLog = (typeof window !== 'undefined' && window._oxyRtcLog) || [];
          if (_rtcLog.length) {
            Object.keys(allNights).forEach(function (_k) {
              var _n = allNights[_k];
              if (_n && _n._o2BinSource === true) _o2AttachRtcVerification(_n, _rtcLog);
            });
          } else if (typeof window !== 'undefined' && window._oxyRtcSidecarEmpty === true) {
            // ∅ THE BATCH CARRIED A RING-CLOCK SIDECAR AND IT HELD NOTHING. The verification is
            // UNMEASURED, and that is a different fact from a batch nobody paired one with, so the
            // night says which. Nothing else moves: no `timingSource` and no offset are attached,
            // exactly as on the road where no sidecar arrived, and this road is the only writer of
            // the key, so every night decoded without a sidecar keeps its bytes.
            Object.keys(allNights).forEach(function (_k) {
              var _n = allNights[_k];
              if (_n && _n._o2BinSource === true)
                _n.rtcSidecarReason =
                  'ring-clock sidecar present and empty (sidecar-empty) — the header is stamped on open, so 0 bytes is a capture that stopped before the first flush: the RTC verification is UNMEASURED, never verified against zero reads';
            });
          }
          /* API sweep F001 — the evidence envelope pairs with a night on its own. It used to attach only
             inside the ring-clock branch, so a batch with an envelope and no clock sidecar lost it. */
          var _acqBag = (typeof window !== 'undefined' && window._oxyAcqEvidence) || null;
          if (_acqBag)
            Object.keys(allNights).forEach(function (_k) {
              if (allNights[_k]) _o2AttachAcqEvidence(allNights[_k], _acqBag);
            });
        } catch (_eRt) {
          /* the matcher is pure — a throw here means a shape we did not expect, not a compute path */
        }
        var nights = Object.keys(allNights);
        console.log('[O2Ring] Parsed nights:', Object.keys(allNights).length); // N2: dropped the date-list dump
        // If this batch added no new nights but had parse errors, the displayed
        // metrics are stale (from previously loaded files). Warn prominently.
        var _newNights = window._batchNewNights || 0;
        window._batchNewNights = 0;
        if (_newNights === 0 && window._csvParseErrors && window._csvParseErrors.length && nights.length) {
          window._csvParseErrors.unshift('Note: no new nights were added from these files — the metrics below are from previously loaded files.');
        }
        if (!nights.length) {
          var dbg = window._csvParseErrors && window._csvParseErrors.length ? '\n\nDebug info:\n' + window._csvParseErrors.join('\n') : '';
          var errMsg = 'No valid data found. Upload raw O2Ring CSV files (O2Ring S *.csv) or pre-processed .json/.jsonl summaries.' + dbg;
          _ui.showError(errMsg);
          setIfPresent('results', 'innerHTML', '<div class="results-error"><strong>⚠️ Parse failed</strong><br>' + errMsg.replace(/\n/g, '<br>') + '</div>');
          safeStyle('results', 'display', 'block');
          window._csvParseErrors = [];
          return;
        }
        _ui.setProgress(95);
        _ui.setStatus('Rendering ' + nights.length + ' night' + (nights.length > 1 ? 's' : '') + '…');
        // Small yield to let the progress bar repaint before heavy render
        setTimeout(function () {
          _ui.setProgress(100);
          // SECURITY-REMEDIATION-2026-07-11 F4 (drop): removed the _cacheO2CSV call that persisted the
          // whole raw CSV to localStorage — raw recordings no longer sit at rest (minimization-clean;
          // also removes F1's payload). The window._cacheO2CSV definition went with the shell block.
          _ui.setStatus('');
          _ui.renderAll();
          // Waveform SpO₂ pairs (0x05 stream + device CSV): compute + render once both halves are in.
          // A lone pair matches by exclusivity when the stems differ (e.g. re-exported filenames).
          try {
            var _w2 = window._oxyW2 || {};
            var _w2s = window._oxyW2S || {};
            var _w2r = window._oxyW2R || {};
            var _wk = Object.keys(_w2);
            var _sk = Object.keys(_w2s);
            _wk.forEach(function (stem) {
              var exact = Object.prototype.hasOwnProperty.call(_w2s, stem);
              var rows2 = exact ? _w2s[stem] : _wk.length === 1 && _sk.length === 1 ? _w2s[_sk[0]] : null;
              if (!rows2) return;
              /* THE CALLER IS THE HALF THAT WAS MISSING. `parsePPG2W` is where the sidecar is read, but
                 a parser that accepts an optional companion no production caller ever passes is inert —
                 the exact state `_PPGRUNS` was in for four months (#3060: "it had a reader and no
                 caller"). An absent sidecar leaves `runsText` undefined, `_parsePinnedRuns` returns
                 null, and every other field of the result is unchanged. */
              var res = spo2WaveformTrend(parsePPG2W(_w2[stem], { runsText: _w2r[stem] }), rows2);
              /* An EXACT-stem pair always renders — including its refusals; that is the honesty
                 surface. The lone-pair exclusivity fallback exists for re-exported filenames, and it
                 can guess WRONG across sessions (measured 2026-08-20: it paired a fresh waveform with
                 a stale device series from an earlier drop — zero time overlap — then consumed the
                 stash, so the REAL pair arriving one drop later found nothing to pair with). So the
                 fallback only COMMITS (renders + consumes) when the trend is actually usable; an
                 unusable guess leaves the stash intact for the right partner. */
              if (exact || res.usable) {
                if (typeof window.oxyRenderSpo2w === 'function') window.oxyRenderSpo2w(res, stem);
                delete _w2[stem];
                /* Consumed with its waveform. It is keyed by the SAME stem, so leaving it behind would
                   let this night's validity spans refuse a LATER night's bins — a stale sidecar is
                   worse than none, because its refusals look exactly like real ones. */
                delete _w2r[stem];
              }
            });
          } catch (_ew2) {
            /* a trend failure must never block night rendering */
          }
          setIfPresent('fileInput', 'value', '');
          // Surface any per-file parse warnings as a non-blocking banner
          if (window._csvParseErrors && window._csvParseErrors.length) {
            var warnEl = document.getElementById('results');
            if (warnEl) {
              var banner = document.createElement('details');
              banner.className = 'parse-warning-banner';
              var _errLines = window._csvParseErrors
                .map(function (e) {
                  // entries are escaped at push time — do not re-escape here
                  return '<div class="warning-line">' + e + '</div>';
                })
                .join('');
              banner.innerHTML =
                '<summary class="pwb-summary">' +
                '<span class="pwb-header">⚠️ ' +
                window._csvParseErrors.length +
                ' parse issue(s)</span>' + // Shrike 2628 F3: the count is of entries, and one file can add more than one
                '<button class="btn btn-outline pwb-dismiss" data-act="removeClosest" data-sel=".parse-warning-banner">✕</button>' +
                '</summary>' +
                '<div class="pwb-body">' +
                _errLines +
                '</div>';
              warnEl.insertBefore(banner, warnEl.firstChild);
            }
            window._csvParseErrors = [];
          }
        }, 30);
      })
      .catch(function (e) {
        _ui.setProgress(0);
        var errEl = document.getElementById('results');
        if (errEl) {
          errEl.innerHTML =
            '<div class="results-error-block">' +
            '<strong>⚠ Processing Error</strong><br><code class="error-code">' +
            escHTML(String(e)) +
            '</code>' + // F3: escape error text (may echo a crafted filename)
            '<br><br><button class="btn btn-outline" data-act="clearAll">Clear &amp; try again</button></div>';
          errEl.style.display = 'block';
        }
        console.error('processFiles catch:', e);
      });
  }

  function readFile(file) {
    return new Promise(function (resolve) {
      // OxyDex loads O2Ring data only (.dat/.bin/.csv). Reject EDF and other
      // non-oximetry formats early — drag-and-drop bypasses the file input's
      // accept filter, and EDF binary decodes to 0-row garbage.
      if (/\.edf$/i.test(file.name)) {
        if (!window._csvParseErrors) window._csvParseErrors = [];
        window._csvParseErrors.push(escHTML(file.name) + ': EDF format not supported \u2014 OxyDex loads O2Ring .dat/.bin/.csv files only.');
        resolve(null);
        return;
      }
      var reader = new FileReader();
      reader.onload = function (e) {
        try {
          var _buf = /** @type {any} */ (e.target).result; // ArrayBuffer
          var _bytes = new Uint8Array(_buf);
          // ── O2Ring native binary (.bin, or .bin renamed to .txt) ──
          if (isO2RingBin(_bytes)) {
            var _o2Start = _o2BinAnchor(file.name, file);
            /* ∅ OXS-1 F3 — NAME THE REFUSAL. With no 14-digit session stamp and no file write
               time the date is genuinely unknown, so every decoded row is time-only and the parser
               refuses each one (`clock.js:220` never fabricates an anchor). The reader used to read
               "binary decoded to 0 rows (need ≥60)", which describes a short recording. The
               reason is the absent anchor, and this says so. */
            if (!_o2Start) {
              if (!window._csvParseErrors) window._csvParseErrors = [];
              window._csvParseErrors.push(escHTML(file.name) + ': undated binary \u2014 no 14-digit session stamp and no file write time, so every record refuses (reason: no-date-anchor).');
              resolve(null);
              return;
            }
            var _binReport = { unread: 0 };
            var _binCsv = decodeO2RingBinToCSV(_bytes, file.name, file, _binReport);
            if (_binReport.unread > 0) {
              if (!window._csvParseErrors) window._csvParseErrors = [];
              window._csvParseErrors.push(escHTML(file.name) + ': the file has no trailer, and ' + _binReport.unread + ' record(s) after its end mark look like readings. OxyDex did not read them.');
            }
            var _binRows = parseCSV(_binCsv, { fname: file.name, file: file });
            if (!_binRows || _binRows.length < 60) {
              if (!window._csvParseErrors) window._csvParseErrors = [];
              window._csvParseErrors.push(escHTML(file.name) + ': binary decoded to ' + (_binRows ? _binRows.length : 0) + ' rows (need \u226560).');
            }
            var _binNight = _binRows && _binRows.length >= 60 ? processNight(_binRows, file.name, { settle: true }) : null;
            // FINISHED-WORK-IMPROVEMENTS §A 2a — a .bin/.dat night's timebase is the RING RTC (via the
            // 14-digit filename stamp); mark it so the drop-batch matcher below knows this is the
            // RTC-auditable population (a CSV night is host-stamped by the phone — attaching a
            // sidecar read's offset there would misattribute).
            /* OXS-1 F2 — ONLY A FILENAME-STAMPED NIGHT IS RTC-AUDITABLE. A night anchored on
               `lastModified` carries the FILE's clock in the reader's zone, so declaring a ring-clock
               sidecar's offset against it would verify the wrong timebase. Such a night names its
               anchor in `startSource` and stays out of that population. */
            if (_binNight) {
              if (_o2Start.source === 'filename-stamp') _binNight._o2BinSource = true;
              else _binNight.startSource = _o2Start.source;
            }
            resolve(_binNight);
            return;
          }
          // Ring-clock sidecar (\`*_rtclog.csv\`, capture-host/writers.py:RingClockLogWriter). Stash
          // rows onto a batch bag; the pairing with each .bin/.dat night runs after every file
          // resolves, so drop order does not matter (same posture as \`_PPG2W.txt\`/\`_SPO2.csv\`).
          if (/_rtclog\.csv$/i.test(file.name)) {
            var _rtcText = new TextDecoder('utf-8').decode(_buf);
            var _rtcRows = /** @type {any} */ (parseRingClockLog(_rtcText));
            // ∅ A PRESENT, EMPTY sidecar (ruling 2026-11-26) is NOT a sidecar that recorded no clock
            // read. It goes on its own flag rather than into the bag: concatenating nothing would
            // leave the batch indistinguishable from one that was never handed a sidecar at all.
            if (_rtcRows && _rtcRows.err) {
              window._oxyRtcSidecarEmpty = true;
            } else if (_rtcRows && _rtcRows.length) {
              window._oxyRtcLog = (window._oxyRtcLog || []).concat(_rtcRows);
            }
            resolve(null);
            return;
          }
          // Acquisition Evidence sidecar (`*.meta.json`, capture-host/pull_session.py — the generalized
          // sidecar carrying `acquisition_evidence`, ACQ-EVIDENCE-CONTRACT-2026-08-24-BRIEF Phase C).
          // Same batch-bag posture as the rtclog above: stash the envelope keyed by session_id; the
          // pairing with each .dat night runs after every file resolves, so drop order does not matter.
          // READ-ONLY surfacing — this NEVER gates or modifies any science (contract §4); a batch with
          // no envelope behaves exactly as today (contract §19 back-compat).
          if (/\.meta\.json$/i.test(file.name)) {
            try {
              var _metaObj = JSON.parse(new TextDecoder('utf-8').decode(_buf));
              var _acqEv = _metaObj && _metaObj.acquisition_evidence;
              if (_acqEv && _acqEv.session_id) {
                window._oxyAcqEvidence = window._oxyAcqEvidence || {};
                window._oxyAcqEvidence[_acqEv.session_id] = _acqEv;
              }
            } catch (_me) {
              /* a malformed sidecar is ignored — never blocks the night's own science */
            }
            resolve(null);
            return;
          }
          // ── Text formats (CSV / JSON / JSONL) — decode UTF-8 (== old readAsText) ──
          var text = new TextDecoder('utf-8').decode(_buf).trim();
          // Auto-detect: JSON/JSONL (pre-processed summaries) vs raw CSV
          if (text.charAt(0) === '{' || text.charAt(0) === '[') {
            // ── SELF-INGEST: route OxyDex's OWN ganglior.node-export envelope (SELF-INGEST-2026-06-27) ──
            // The v2.0 envelope starts with '{' and has NO top-level date, so parseJSONL returns [] and
            // the single-object branch (needs .date) would miss it. Detect + route to oxyLoadOwnExport
            // BEFORE the legacy paths; a foreign-node export is rejected with a redirect message (surfaced
            // via _csvParseErrors), never mis-loaded. renderAll honors review mode only when EVERY loaded
            // night is _fromExport (a mixed raw+export batch falls back to the normal analysis view).
            try {
              var _env = JSON.parse(text);
              if (_env && _env.schema && _env.schema.name === 'ganglior.node-export') {
                var _r = oxyLoadOwnExport(_env);
                if (!_r.ok) {
                  if (!window._csvParseErrors) window._csvParseErrors = [];
                  window._csvParseErrors.push((file && file.name ? escHTML(file.name) + ': ' : '') + escHTML(_r.message));
                  resolve(null);
                  return;
                }
                window._oxyReview = {
                  provenance: _r.provenance,
                  generated: _r.generated,
                  kernel: _r.kernel,
                  events: _r.events,
                  crossNight: _r.crossNight,
                  node: _r.node,
                  scrubbed: _r.scrubbed,
                  derivedFrom: _r.derivedFrom,
                  recording: _r.recording,
                  multiNight: _r.multiNight
                };
                resolve(_r.nights);
                return;
              }
            } catch (_eEnv) {
              /* not parseable as one JSON object \u2014 fall through to JSONL/array paths */
            }
            var nights = parseJSONL(text);
            if (nights.length) {
              /* ∅ Shrike 2628 F2 — name the lines that did not load beside the nights that did. */
              var _u = /** @type {any} */ (nights).unloaded,
                _lost = _u ? _u.malformed + _u.noNight + _u.badDate + _u.failed : 0;
              if (_lost) {
                var _why = [];
                if (_u.malformed) _why.push(_u.malformed + ' do not parse');
                if (_u.noNight) _why.push(_u.noNight + ' hold no night');
                if (_u.badDate) _why.push(_u.badDate + ' hold a date that is not YYYY-MM-DD');
                if (_u.failed) _why.push(_u.failed + ' could not be read as a night');
                if (!window._csvParseErrors) window._csvParseErrors = [];
                window._csvParseErrors.push(
                  (file && file.name ? escHTML(file.name) + ': ' : '') + escHTML(_lost + ' of ' + _u.lines + ' lines did not load (' + _why.join(', ') + '); the other ' + nights.length + ' loaded.')
                );
              }
              resolve(nights);
              return;
            }
            // Try single JSON object
            /* ∅ NAME THE REFUSAL. This arm resolved null with no entry, so in a drop where another
               file loaded, the banner listed no word about this one. The reason separates text that
               does not parse from JSON that parses but holds no night. */
            var _jsonWhy = 'JSON with no night in it \u2014 no date field and no OxyDex export envelope, so it was not loaded.';
            try {
              var single = JSON.parse(text);
              if (single && single.date && oxyNightDateOk(single.date)) {
                resolve([single]);
                return;
              }
              if (single && single.date) _jsonWhy = 'the date of its night is not YYYY-MM-DD, so it was not loaded.';
            } catch (e2) {
              _jsonWhy = 'starts like JSON but does not parse (' + String((e2 && e2.message) || e2) + '), so it was not loaded.';
            }
            var _uAll = /** @type {any} */ (nights).unloaded;
            if (_uAll && _uAll.badDate) _jsonWhy = _uAll.badDate + ' of ' + _uAll.lines + ' lines hold a date that is not YYYY-MM-DD, and no line loaded.';
            if (!window._csvParseErrors) window._csvParseErrors = [];
            window._csvParseErrors.push((file && file.name ? escHTML(file.name) + ': ' : '') + escHTML(_jsonWhy));
            resolve(null);
            return;
          }
          // O2Ring/OxyDex summary export is EXPORT-ONLY (DEX-EVENT-UNIFY-AND-CSV-BRIEF Task B).
          // It is NOT a re-import boundary: reconstructing a full night by string-matching ~80
          // human labels was lossy by construction and the dominant historical OxyDex bug source
          // (0-is-falsy drops, key-trim mismatches, ReferenceErrors). To reload an analyzed night,
          // use its .json export — parseJSONL / single-JSON round-trips the full night losslessly.
          var cleanText = text.replace(/^[\uFEFF\r\n\s]+/, '');
          // N2: removed console.log of raw cleanText bytes.
          // Waveform SpO₂ pair intake (owner-ordered 2026-08-20, moved from PpgDex — OxyDex is the
          // SpO₂ node): a capture-host `_PPG2W.txt` is the O2Ring 0x05 raw two-channel stream, not a
          // night CSV. Stash it for pairing with its `_SPO2.csv` sibling; the pairing + trend render
          // happen after ALL dropped files are read, so drop order cannot matter. Never a night alone.
          /* Its validity sidecar (SAMPLE-VALIDITY-ENVELOPE §3.2 row `ppg2w`). Tested FIRST and by its
             own suffix: the writer derives the name by APPENDING to the stream suffix
             (`writers.py` — `…_PPG2W.txt` → `…_PPG2WRUNS.txt`), so the two names share a prefix and
             only the anchored `$` keeps them apart. Explicit order rather than relying on that anchor,
             because the anchor is the whole of what distinguishes them and a later edit could lose it.
             PAIRED EXACTLY, not by nearest stamp — stripping each suffix yields the SAME stem by
             construction, so there is no proximity heuristic here to get wrong (contrast the
             `_SPO2.csv` pairing below, which needs one because the two files are separate exports). */
          if (/_PPG2WRUNS\.txt$/i.test(file.name)) {
            // biome-ignore lint/suspicious/noAssignInExpressions: source-pinned pattern (SAMPLE-VALIDITY-ENVELOPE test)
            (window._oxyW2R = window._oxyW2R || {})[file.name.replace(/_PPG2WRUNS\.txt$/i, '')] = text;
            resolve(null);
            return;
          }
          if (/_PPG2W\.txt$/i.test(file.name)) {
            // biome-ignore lint/suspicious/noAssignInExpressions: source-pinned pattern
            (window._oxyW2 = window._oxyW2 || {})[file.name.replace(/_PPG2W\.txt$/i, '')] = text;
            resolve(null);
            return;
          }
          if (cleanText.indexOf('OxyDex Night Summary') === 0 || cleanText.indexOf('O2Ring Night Summary') === 0) {
            if (!window._csvParseErrors) window._csvParseErrors = [];
            window._csvParseErrors.push(
              escHTML(file.name) + ': this is a human-readable summary CSV (export-only). ' + 'To reload a night, use its .json export. Raw O2Ring CSVs and .json/.jsonl still import normally.'
            );
            resolve(null);
            return;
          }

          // Raw CSV path
          var rows = parseCSV(text, { fname: file.name, file: file });
          // The _SPO2.csv half of a waveform pair: keep the parsed rows for spo2WaveformTrend (the
          // night itself still loads normally below — the trend is an EXTRA card, never a replacement).
          if (/_SPO2\.csv$/i.test(file.name) && rows && rows.length) {
            // biome-ignore lint/suspicious/noAssignInExpressions: source-pinned pattern
            (window._oxyW2S = window._oxyW2S || {})[file.name.replace(/_SPO2\.csv$/i, '')] = rows;
          }
          if (!rows || rows.length < 60) {
            // Debug: store first lines for error reporting
            var preview = text.split(/\r?\n/).slice(0, 3).join(' | ');
            if (!window._csvParseErrors) window._csvParseErrors = [];
            window._csvParseErrors.push(escHTML(file.name) + ': ' + rows.length + ' rows parsed. Preview: ' + escHTML(preview.substring(0, 120)));
          }
          if (!rows || rows.length < 60) {
            resolve(null);
            return;
          }
          /* OXS-1 F1 — ONE FILE, POSSIBLY SEVERAL SESSIONS. `handleFiles` already flattens an array
             from this promise, and an unsplit file resolves the single night it always did. A segment
             under the 60-row floor builds no night, and the reader is told which session it was. */
          var _oxySegs = _o2SplitSessions(rows);
          var _oxyNights = [];
          for (var _sgi = 0; _sgi < _oxySegs.length; _sgi++) {
            var _seg = _oxySegs[_sgi];
            var _segRefusal = _seg && _seg.length >= 60 ? oxyCadenceRefusal(_seg) : null;
            if (_segRefusal) {
              if (!window._csvParseErrors) window._csvParseErrors = [];
              window._csvParseErrors.push(escHTML(file.name) + ': session ' + (_sgi + 1) + ' of ' + _oxySegs.length + ' refused, ' + escHTML(_segRefusal));
            } else if (_seg && _seg.length >= 60) {
              _oxyNights.push(processNight(_seg, file.name, { settle: true }));
            } else if (_seg && _seg.length) {
              if (!window._csvParseErrors) window._csvParseErrors = [];
              window._csvParseErrors.push(escHTML(file.name) + ': session ' + (_sgi + 1) + ' of ' + _oxySegs.length + ' holds ' + _seg.length + ' rows, under the 60-row floor \u2014 no night built.');
            }
          }
          resolve(_oxyNights.length === 1 ? _oxyNights[0] : _oxyNights.length ? _oxyNights : null);
        } catch (err) {
          if (!window._csvParseErrors) window._csvParseErrors = [];
          window._csvParseErrors.push(escHTML(file.name) + ' ERROR: ' + escHTML(err && err.message ? err.message : String(err)));
          resolve(null);
        }
      };
      reader.onerror = function () {
        if (!window._csvParseErrors) window._csvParseErrors = [];
        window._csvParseErrors.push(escHTML(file.name) + ': file could not be read (FileReader error)');
        resolve(null);
      };
      reader.readAsArrayBuffer(file);
    });
  }

  // ═══════════════════════════════════════════
  // PARSE
  // ═══════════════════════════════════════════
  /* ∅ (OX-3) — the band the body can hold, in bpm. A pulse outside it is NOT a reading of the
     pulse, so every ingestion road writes `null` for it: `parseCSV` for a CSV cell, `_oxyEnsureRows`
     for a rows array, a SignalFrame or a self-ingested export. Both roads read ONE band, because a
     0 bpm row used to delete the whole row on the first and survive as a measured 0 on the second.
     This is WIDER than `SELFGATE.PULSE_MIN`/`PULSE_MAX`: a pulse of 25 bpm is implausibly low and
     still MEASURED, so the self-gate may read it as a real perfusion collapse. */
  var PULSE_PLAUSIBLE_MIN = 20,
    PULSE_PLAUSIBLE_MAX = 250;
  function _pulseOrNull(v) {
    if (v == null || !isFinite(v)) return null;
    return v < PULSE_PLAUSIBLE_MIN || v > PULSE_PLAUSIBLE_MAX ? null : v;
  }
  function parseCSV(text, fileMeta) {
    text = text.replace(/^\uFEFF/, '');
    var lines = text.split(/\r?\n/);
    if (!lines.length) return [];

    // Detect header and column mapping
    var headerLine = '',
      headerIdx = 0;
    for (var i = 0; i < Math.min(8, lines.length); i++) {
      var l = lines[i].toLowerCase();
      if (l.indexOf('spo2') >= 0 || l.indexOf('pulse') >= 0 || l.indexOf('time') >= 0 || l.indexOf('o2') >= 0) {
        headerLine = lines[i].toLowerCase();
        headerIdx = i;
        break;
      }
    }

    // DELIMITER (OXYDEX-PULSE-RESOURCING §4 Phase 1). The ViHealth SpO₂ export is comma-separated;
    // the Health-Box `*_OXYFRAME.txt` sidecar is a semicolon-separated SUPERSET of it — same
    // spo2/pulse/motion columns (so every SpO₂ metric is byte-identical either way) PLUS the O2Ring
    // live-header **perfusion index** (`pi_pct`, from frame byte [7]÷10) that the ViHealth CSV layout
    // has no column for. Detect the delimiter once so OxyDex can ingest either; a comma file simply
    // has no pi column and PI reads null (absent-safe, no fabrication).
    var DELIM = headerLine.indexOf(';') >= 0 && (headerLine.indexOf(';') < headerLine.indexOf(',') || headerLine.indexOf(',') < 0) ? ';' : ',';

    // Parse header columns
    var hcols = headerLine
      ? headerLine.split(DELIM).map(function (c) {
          return c.trim().replace(/[^a-z0-9]/g, '');
        })
      : [];
    var timeCol = -1,
      spo2Col = -1,
      hrCol = -1,
      motionCol = -1,
      piCol = -1;
    hcols.forEach(function (c, i) {
      if ((c.indexOf('time') >= 0 || c.indexOf('date') >= 0) && timeCol < 0) timeCol = i;
      if ((c.indexOf('spo2') >= 0 || c.indexOf('o2') >= 0 || c.indexOf('sao2') >= 0 || c.indexOf('oxygen') >= 0) && spo2Col < 0) spo2Col = i;
      if ((c.indexOf('pulse') >= 0 || c.indexOf('pr') === 0 || c.indexOf('hr') === 0 || c.indexOf('bpm') >= 0) && hrCol < 0) hrCol = i;
      if (c.indexOf('motion') >= 0 && motionCol < 0) motionCol = i;
      // `pi_pct` → 'pipct'; guard against 'ppi'/'spo2'/'pulse' by requiring it to START with 'pi' or name 'perfus'
      if ((c.indexOf('pi') === 0 || c.indexOf('perfus') >= 0) && piCol < 0) piCol = i;
    });

    // Fallback: if header detection failed or columns not found, try auto-detect from first data row
    var firstDataIdx = headerLine ? headerIdx + 1 : 0;
    /* 🔴 §∅ — A HEADER THAT NAMES ITS COLUMNS IS NEVER RE-READ BY POSITION (tracer audit #4706, TR-1).
       The fallback below assigns time/SpO₂/HR/motion as `j, j+1, j+2, j+3`. It used to run whenever
       ANY one of time/SpO₂/HR was unnamed, so a header `Time,Oxygen Level,Motion` (an O2Ring CSV with
       no pulse column) re-read the Motion column as HR. A still night (motion 0) failed the 20–250 bpm
       check on every row and parsed EMPTY; a restless one kept the rows whose motion count looked like
       a pulse and published motion counts as HR. Measured on motion 0,58,3,200,0: 2 rows kept, HR 58
       and 200, motion null. So the fallback now runs only when the header named NONE of the three:
       a column the header leaves out is ABSENT (its cells read null), never borrowed from a neighbour. */
    var _headerNamed = timeCol >= 0 || spo2Col >= 0 || hrCol >= 0;
    /* THE HEADERLESS COLUMN ORDER IS CITED, NOT GUESSED. A file with no header carries no names, so
       the ORDER is the only thing that maps a cell to a signal. Six places in this tree state the
       O2Ring / ViHealth order, and all six agree that SpO₂ comes before pulse:
         `how-to-collect/oxydex-spo2.md:16`       `briefs/INGEST-AUDIT-BRIEF.md:186`
         `docs/SYNTHETIC-CORPUS-README.md:49`     `synth-gen.js:212` and `:217`
         `oxydex-dsp.js:401` (this node's own summary writer)
         `briefs/O2RING-RAW-STREAMS-ABSENT-2026-08-04-BRIEF.md:68`
       The offsets below count from the timestamp field the scan finds, and they are the same offsets
       the last-resort defaults assume. Never reorder them without moving all six documents first. */
    var HEADERLESS_OFFSETS = { spo2: 1, hr: 2, motion: 3 };
    /* `_colSource` records WHICH route chose the columns, captured before the last-resort defaults
       overwrite the evidence. It leaves parseCSV on the rows array — see `return rows` below. */
    var _colSource = _headerNamed ? 'header' : 'none';
    if (!_headerNamed) {
      // Try rows until we find a valid one
      for (var i = firstDataIdx; i < Math.min(firstDataIdx + 5, lines.length); i++) {
        var parts = lines[i].trim().split(',');
        if (parts.length < 3) continue;
        // Find which column looks like a timestamp (contains ':')
        for (var j = 0; j < Math.min(parts.length, 3); j++) {
          if (parts[j].indexOf(':') >= 0) {
            timeCol = j;
            spo2Col = j + HEADERLESS_OFFSETS.spo2;
            hrCol = j + HEADERLESS_OFFSETS.hr;
            motionCol = j + HEADERLESS_OFFSETS.motion < parts.length ? j + HEADERLESS_OFFSETS.motion : -1;
            _colSource = 'positional';
            break;
          }
        }
        if (timeCol >= 0) break;
      }
    }

    // Last resort defaults — only for an unrecognised layout; a named header keeps its absences.
    if (_colSource === 'none') _colSource = 'default';
    if (timeCol < 0) timeCol = 0;
    if (!_headerNamed && spo2Col < 0) spo2Col = 1;
    if (!_headerNamed && hrCol < 0) hrCol = 2;

    var rows = [];
    var _anchorMs = fileMeta ? _o2DateAnchorMs(fileMeta.fname, fileMeta.file) : null;
    var _prevTMs = null;
    /* OXS-1 F1 — WHETHER THE ROWS CARRIED A DATE AT ALL. A time-only file states no date for any
       session after the first, and the session splitter below needs that fact: it may roll a new
       session forward only where the stamps never carried a date of their own. One counter, read
       after the loop. */
    var _timeOnlyStamps = 0;
    /* CLOCK CONTRACT §1 — the zone offset that the stamps state. `undefined` before the first row; one
       row that disagrees, or that states none, makes it null for the file and it stays null. */
    var _fileOffset;
    // CLOCK CONTRACT §3 — resolve the file's date order ONCE, before parsing any row. O2Ring ships BOTH
    // DD/MM/YYYY and MM/DD/YYYY; deciding per-row lets an MM/DD file flip order mid-file (06/12 → Dec 6,
    // then 06/13 → Jun 13), which runs the clock BACKWARD and collapses the night's ODI to 0.
    var _stamps = [];
    for (var _si = firstDataIdx; _si < lines.length; _si++) {
      var _sp = lines[_si].trim().split(DELIM);
      if (_sp.length >= 3 && timeCol < _sp.length) _stamps.push(_sp[timeCol].trim());
    }
    var _order = DexClock.resolveDMY(_stamps, true); // O2Ring default is DMY when genuinely ambiguous
    // §1.1 — pass the contradiction through so the ambiguous slash shapes refuse instead of guessing.
    // This is the node the finding's repro used: one anomalous row moved a proven-MDY night 6 months.
    var _tsOpts = { preferDMY: _order.dmy, dmyLocked: _order.locked, dmyContradictory: _order.contradictory === true };
    /* ∅ — WHAT THE PARSER DROPPED TRAVELS WITH THE ROWS (row
       `2026-11-25-three-parsers-drop-rows-without-a-count`). A row this parser cannot read is removed,
       and nothing counted it, so a file that lost rows published the same shape as a file that lost
       none. The ECGDex companion parsers already carry this count (`parseDeviceRR`, `parseDeviceHR`);
       this is that count on the OxyDex CSV path, by REASON, because "unreadable" and "out of band"
       are different findings about a device.
       ⚠ A BLANK LINE IS NOT A DROPPED ROW. The short-row arm reads the raw line first: counting a
       blank one would report a drop on every file that ends with a newline, which is every file.
       The counter rides the ARRAY beside `columnSource`, under the same limit documented there. */
    var _dropped = { total: 0, short: 0, unreadable: 0, outOfRange: 0, stamp: 0 };
    var _pulseNulled = 0;
    for (var i = firstDataIdx; i < lines.length; i++) {
      var p = lines[i].trim().split(DELIM);
      if (p.length < 3) {
        if (lines[i].trim()) {
          _dropped.total++;
          _dropped.short++;
        }
        continue;
      }
      var tStr = timeCol < p.length ? p[timeCol].trim() : '';
      var sStr = spo2Col >= 0 && spo2Col < p.length ? p[spo2Col].trim() : '';
      var hStr = hrCol >= 0 && hrCol < p.length ? p[hrCol].trim() : '';
      /* NO MOTION COLUMN IS ABSENCE, NOT STILLNESS (DEEP-AUDIT-V §2.3 F15 — bug class 3a).
         This defaulted to the STRING '0' whenever the file carried no Motion column (a 3-column
         oximeter CSV — a supported OxyDex input, `oxydex-spo2` detects it at 0.8) or the row was too
         short to reach it. Every downstream consumer reads `motion > 0` as movement, so "this device
         has no accelerometer" was published as "the body never moved". Measured on a real night with
         the Motion column removed and SpO₂/HR/time byte-identical:
             motionPct   1.8 → 0        motSleep.sleepEff  98.2 → 100
             wasoPct       4 → 0        sleepArch.wasoMin   8.4 → 0
             stab.components.motion 11 → 100 (a PERFECT motion sub-score) → stab.score 22 → 35
         `null` is the honest value and it reads correctly at every one of the ~20 consumer sites for
         free, because they all test `motion > 0` or `motion === 0` — and `null` satisfies NEITHER, so
         an absent reading is neither moving nor still. (Note this is the OPPOSITE of the `null >= 0`
         trap: `>=` would have admitted it. Do not "simplify" those comparisons to `>=`.)
         The ABSENCE is then handled once, at the same seam `_motionColumnStuck` already uses — see
         `_motionAbsent` in processNight. Deliberately unchanged: a PRESENT column with an empty or
         unparseable cell is NOT a reading either (ABSENCE-SURVEY 1a3cd7699ce2): `parseInt('') || 0` turned it into
         motion 0 — "still" — at the ~20 consumers that read `motion === 0` as stillness. It is null, which
         satisfies neither `> 0` nor `=== 0`; only a genuinely written 0 reads 0. */
      var mStr = motionCol >= 0 && motionCol < p.length ? p[motionCol].trim() : null;
      /* 🔴 §∅ — AN ABSENT SpO₂ CELL NULLS THE READING; IT DOES NOT DELETE THE ROW. This used to
         `continue`, so the row never existed: `nTotal` counted only survivors and a gapped night
         reported FULL coverage of a SHORTENED recording. Measured on the committed fixture
         `synthetic_oxydex_o2ring_gap.csv` — 7200 data rows, 1800 with a blank or dash Oxygen Level —
         parseCSV returned 5400 and `nMeasured/nTotal` could only ever be 5400/5400. The #3321
         accounting was honest only for absences that SURVIVE parsing; a consumer cannot null what the
         parser already erased.
         This is the treatment the MOTION column in this same loop already gets, for the same reason
         ("an absent reading is neither moving nor still"): the cell's absence travels as `null`, and
         the timestamp, pulse and motion the row DOES carry are kept.
         ⚠️ THE DROP RULES BELOW ARE UNCHANGED, and the conditions are split rather than relaxed: an
         unparseable or out-of-range SpO₂ is still rejected, and so is a bad pulse. A row whose SpO₂ is
         absent is not a row whose SpO₂ is wrong, and widening this fix into the sanity checks would
         start admitting bad data in the name of absence. */
      /* ⚠️ THE PULSE COLUMN NEEDS THE SAME SPLIT, and measurement is why. The device writes `- -` in
         BOTH columns during a gap: all 1800 gap rows of `synthetic_oxydex_o2ring_gap.csv` carry
         `'- -','- -'`. So nulling SpO₂ alone changed NOTHING — `isNaN(hr)` deleted the identical rows
         one line later, and parseCSV still returned 5400 of 7200. An absence fix that stops one line
         short of the data's actual shape is not a partial fix; it is no fix, and it would have shipped
         looking like one. */
      var _absent = function (v) {
        return !v || v === '- -' || v === '--' || v === '';
      };
      var _spo2Absent = _absent(sStr),
        _hrAbsent = _absent(hStr);
      var _sv = _spo2Absent ? null : parseInt(sStr, 10),
        _hv = _hrAbsent ? null : parseInt(hStr, 10),
        _mv = mStr == null || mStr === '' ? NaN : parseInt(mStr, 10),
        motion = isNaN(_mv) ? null : _mv;
      /* UNPARSEABLE AND OUT-OF-RANGE STILL DROP THE ROW. `'zz'` is not an absence — it is a reading
         the file claims to have and we cannot read, and admitting it as `null` would let bad data in
         through the door absence opened. The conditions are split, never relaxed. */
      if (!_spo2Absent && !Number.isFinite(_sv)) {
        _dropped.total++;
        _dropped.unreadable++;
        continue;
      }
      if (!_hrAbsent && !Number.isFinite(_hv)) {
        _dropped.total++;
        _dropped.unreadable++;
        continue;
      }
      if (_sv != null && (_sv < OX_SPO2_MIN || _sv > OX_SPO2_MAX)) {
        _dropped.total++;
        _dropped.outOfRange++;
        continue; // sanity check
      }
      /* 🔴 ∅ (OX-3, Tern batch 168 F2) — AN IMPLAUSIBLE PULSE NULLS THE PULSE; IT DOES NOT
         DELETE THE ROW. A ring that loses contact writes 0 bpm, and that row still carries a
         MEASURED SpO₂. The drop took the SpO₂ with it: on a 30-row file whose 10 pulse-0 rows read
         SpO₂ 88, parseCSV returned 20 rows all at 97, so the desaturation was gone before any
         detector ran. This is the treatment the SpO₂ and Motion cells in this same loop already
         get — the absence travels as `null`, and the row keeps what it does carry.
         THE SPLIT HOLDS: an UNPARSEABLE pulse still drops the row at the `Number.isFinite` test
         above. `'zz'` is a reading the file claims and we cannot read, which is not the same as a
         reading the body cannot hold. `_pulseNulled` is published only when it fires, so a healthy
         night's `rowsDropped` is byte-identical. */
      if (_hv != null && _pulseOrNull(_hv) == null) {
        _hv = null;
        _pulseNulled++;
      }
      var spo2 = _sv,
        hr = _hv;
      // Perfusion index (§4 Phase 1): present only on the OXYFRAME sidecar. `pi_pct` = 0 is the ring's
      // "no perfusion reading" sentinel, NOT a real 0 % — treat it as ABSENT (null), never as a value
      // (mirrors the SpO₂ '- -' handling above). A comma file has no pi column ⇒ piCol < 0 ⇒ null.
      var pi = null;
      if (piCol >= 0 && piCol < p.length) {
        var _pv = parseFloat(p[piCol]);
        if (isFinite(_pv) && _pv > 0) pi = _pv;
      }
      // CLOCK-UNIFY: floating wall-clock ms is the source of truth. row.t is a derived
      // compat Date, ALWAYS read back with getUTC*. Time-only rows anchor to _anchorMs
      // and roll forward monotonically past midnight (no Jan-2000, no +86400000 hack).
      var _ts = parseTimestamp(tStr, { dateAnchorMs: _anchorMs, prevTMs: _prevTMs, preferDMY: _tsOpts.preferDMY, dmyLocked: _tsOpts.dmyLocked, dmyContradictory: _tsOpts.dmyContradictory });
      if (!_ts) {
        _dropped.total++;
        _dropped.stamp++;
        continue;
      }
      if (O2_TIME_ONLY_RE.test(tStr)) _timeOnlyStamps++;
      _prevTMs = _ts.tMs;
      if (_fileOffset === undefined) _fileOffset = _ts.offsetMin;
      else if (_fileOffset !== _ts.offsetMin) _fileOffset = null;
      rows.push({ tMs: _ts.tMs, t: new Date(_ts.tMs), spo2: spo2, hr: hr, motion: motion, pi: pi });
    }
    /* §∅ — HOW THE COLUMNS WERE CHOSEN TRAVELS WITH THE ROWS. A named header and a positional guess
       build the same row shape, so until now no consumer could tell a cell read from a NAMED column
       from one assigned by OFFSET. The record rides on the ARRAY, not on each row: every existing
       consumer keeps its length, its indexing and its row objects, and `JSON.stringify` drops an
       array's own property, so no export byte moves.
       LIMIT, and it is real: `map`, `slice`, `filter`, `concat` and a spread each return a plain
       array and DROP this property. A consumer that needs it must read it BEFORE it reshapes. Both
       call sites in this file hand `rows` straight to `processNight`, so it survives to there. A
       suite leg pins that limit, so a later refactor cannot lose it quietly. */
    /** @type {any} */ (rows).columnSource = _colSource;
    /* ∅ — the drop count rides the same array, with the same limit: a `map`, `slice`, `filter` or
       spread returns a plain array and loses it, so a consumer reads it BEFORE it reshapes. Both call
       sites in this file hand `rows` straight to `processNight`, which copies it onto the night. */
    if (_pulseNulled > 0) /** @type {any} */ (_dropped).pulseNulled = _pulseNulled;
    /** @type {any} */ (rows).rowsDropped = _dropped;
    // The zone offset of the file, in minutes east of UTC. Null for no zone, and for zones that disagree.
    /** @type {any} */ (rows).offsetMin = _fileOffset === undefined ? null : _fileOffset;
    /* The shape rides the array beside `columnSource`, under the same limit documented there: a
       `map`, `slice`, `filter` or spread returns a plain array and loses it. */
    /** @type {any} */ (rows).stampShape = rows.length ? (_timeOnlyStamps === rows.length ? 'time-only' : _timeOnlyStamps > 0 ? 'mixed' : 'dated') : null;
    return rows;
  }

  /* ── OXS-1 F1 · ONE FILE CAN HOLD MORE THAN ONE SESSION ─────────────────────────────────────────
     A time-only CSV holding two sessions used to import as ONE night. The later session steps BACK
     from the earlier one by 24 h minus the daytime break — 8 h for an ordinary 06:00 → 22:00 gap —
     and `clock.js` rolls only a step back larger than its 12 h slack. So the second session landed
     on the first session's day, 24 h before its true time, and `processNight` returned one night.
     Three readings went with it: the second night never existed, so it could not enter `crossNight`
     or the nightly trend; its samples joined every other node on the wrong date; and the merged
     night's `stats.n` against its `durationMin` stated a cadence a 1 Hz ring cannot produce.
     The remedy is a SPLIT, not a guard, and `handleFiles` already flattens an array from `readFile`.
     THE ROLL IS NARROW. A `clock-step-back` segment moves forward by whole days, and ONLY where
     every stamp in the file was time-only — there the forward-read log is the only evidence of
     order, which is the same monotonic assumption `clock.js` step 5 already makes inside a session.
     A file whose rows carry their own dates keeps every stamp: a backward step there is the file's
     own statement, and this function reports it instead of moving it. */
  var O2_TIME_ONLY_RE = /^\d{1,2}:\d{2}(:\d{2}(\.\d+)?)?$/;
  var O2_SPLIT_BACK_MS = 60000; // a step back over one minute is a new session, never stamp jitter
  var O2_SPLIT_GAP_MS = 43200000; // 12 h — a hole longer than any single night of recording
  function _o2SplitSessions(rows) {
    if (!rows || rows.length < 2) return [rows];
    var cuts = [];
    for (var i = 1; i < rows.length; i++) {
      var a = rows[i - 1] ? rows[i - 1].tMs : null;
      var b = rows[i] ? rows[i].tMs : null;
      if (a == null || b == null) continue; // ∅ a stamp-less row witnesses no step
      if (b < a - O2_SPLIT_BACK_MS) cuts.push({ at: i, reason: 'clock-step-back' });
      else if (b - a > O2_SPLIT_GAP_MS) cuts.push({ at: i, reason: 'gap-exceeds-night' });
    }
    /* THE UNSPLIT FILE RETURNS ITS OWN ARRAY — the same object, so `columnSource`, `rowsDropped` and
       `stampShape` ride it untouched and no existing night's export bytes move. */
    if (!cuts.length) return [rows];
    var _colSrc = /** @type {any} */ (rows).columnSource;
    var _shape = /** @type {any} */ (rows).stampShape;
    var _offset = /** @type {any} */ (rows).offsetMin;
    var _fileDropped = /** @type {any} */ (rows).rowsDropped || null;
    var bounds = [0];
    for (var c = 0; c < cuts.length; c++) bounds.push(cuts[c].at);
    bounds.push(rows.length);
    var out = [];
    for (var sg = 0; sg + 1 < bounds.length; sg++) {
      var seg = rows.slice(bounds[sg], bounds[sg + 1]);
      var reason = sg === 0 ? 'file-start' : cuts[sg - 1].reason;
      var days = 0;
      if (sg > 0 && reason === 'clock-step-back' && _shape === 'time-only') {
        var prevLast = out[sg - 1][out[sg - 1].length - 1].tMs;
        while (seg[0].tMs + days * 86400000 <= prevLast) days++;
      }
      if (days > 0) {
        /* The rolled segment gets NEW row objects, so a caller still holding the parsed array reads
           the stamps the parser read. An unrolled segment shares its rows, which costs nothing. */
        var shift = days * 86400000;
        var rolled = [];
        for (var r = 0; r < seg.length; r++) {
          var src = seg[r];
          var cp = /** @type {any} */ ({});
          var keys = Object.keys(src);
          for (var k = 0; k < keys.length; k++) cp[keys[k]] = src[keys[k]];
          cp.tMs = src.tMs + shift;
          cp.t = new Date(cp.tMs);
          rolled.push(cp);
        }
        seg = rolled;
      }
      /* `slice` returns a plain array and DROPS the parser's own properties, so each one is
         re-attached here. `columnSource` and `stampShape` are file-level facts about every row, so
         each segment carries them. `rowsDropped` is NOT: a dropped line produced no stamp, so no
         segment can own it. Each segment therefore reports `rowsDropped: null` — unmeasured for this
         session, never a zero — and the file's own count rides `sessionSplit.fileRowsDropped`. */
      if (_colSrc !== undefined) /** @type {any} */ (seg).columnSource = _colSrc;
      if (_shape !== undefined) /** @type {any} */ (seg).stampShape = _shape;
      if (_offset !== undefined) /** @type {any} */ (seg).offsetMin = _offset;
      /** @type {any} */ (seg).sessionSplit = { index: sg, count: bounds.length - 1, reason: reason, rolledDays: days, fileRowsDropped: _fileDropped };
      out.push(seg);
    }
    return out;
  }

  // ═══════════════════════════════════════════════════════════════════
  // parseSummaryCSV REMOVED (DEX-EVENT-UNIFY-AND-CSV-BRIEF Task B): the human-readable summary
  // CSV is now export-only. It reconstructed a full night by string-matching ~80 human labels —
  // lossy by construction and the dominant historical bug source. To reload an analyzed night,
  // use its .json export (parseJSONL round-trips losslessly). exportCSV is unchanged.
  // ═══════════════════════════════════════════════════════════════════
  /* parseSummaryCSV() removed — see comment above. */

  // CLOCK-UNIFY: parseTime is retired. The canonical parseTimestamp() (above) is the
  // single source of truth; parseCSV calls it directly with a dateAnchorMs + monotonic
  // prevTMs. This thin wrapper remains only for any legacy caller and returns a derived
  // Date built from floating wall-clock ms (read it back with getUTC*).
  function parseTime(s) {
    var p = parseTimestamp(s, { preferDMY: true });
    return p ? new Date(p.tMs) : null;
  }

  // ═══════════════════════════════════════════
  // ARTIFACT CLEANING
  // ═══════════════════════════════════════════

  // OXYDEX-HR-ARTIFACT-RUNAWAY-FIX Fix 2 (2026-07-03): trim a device warm-up / cool-down PLACEHOLDER
  // block from the edges BEFORE any metric reads the rows. Runs first in processNight — same class of
  // action as parseCSV NULLING the device's '- -' no-reading rows (a non-signal edge block,
  // not real data). The O2Ring holds a byte-frozen (SpO2,HR) placeholder (observed 84/100, motion 0)
  // until the optical perfusion lock, then the true signal starts with an abrupt lock-on step. Left in,
  // that block (a) pins cleanArtifactHR's baseline to the bogus 100 → runaway clamp, and (b) donates a
  // false critical nadir (SpO2 84) to the stats. Detection is:
  //   ADAPTIVE     — trims the frozen run's ACTUAL length (0/8/25 s seen), never a fixed window;
  //   CONSERVATIVE — the run must be byte-frozen-identical in (SpO2,HR), sit at the very edge, be
  //                  ≥ WARMUP_MIN_SEC long, AND be bounded from the real signal by an abrupt lock-on
  //                  step (SpO2 jump ≥ WARMUP_SPO2_STEP OR |ΔHR| ≥ HR_ARTIFACT_JUMP). A smoothly
  //                  settling flat (real elevated HR easing down, stable deep-sleep SpO2, an immediate
  //                  sample-1 lock) has no such step → NOT trimmed;
  //   BOUNDED      — never past WARMUP_MAX_SEC, never below a 60-row floor.
  // Returns {head, tail} counts and mutates `rows` in place so every downstream reader — cleanArtifactHR,
  // computeStats, t0Ms — sees the true signal start. Symmetric tail guard is belt-and-suspenders (this
  // night's cool-down is '- -' rows now carried as null by parseCSV); it fires only on a frozen low block
  // entered via an abrupt step DOWN, so genuine stable-sleep flat tails are kept.
  function trimSensorWarmup(rows) {
    var n = rows.length;
    if (!n) return { head: 0, tail: 0 };
    var MIN = CFG.WARMUP_MIN_SEC,
      MAX = CFG.WARMUP_MAX_SEC;
    var SPO2_STEP = CFG.WARMUP_SPO2_STEP,
      HR_STEP = CFG.HR_ARTIFACT_JUMP,
      FLOOR = 60;
    if (n < FLOOR + MIN + 1) return { head: 0, tail: 0 }; // too short to safely trim anything

    // Length of the run of rows byte-identical in (spo2,hr) to rows[startIdx], walking dir (+1 / -1).
    function frozenRunLen(startIdx, dir) {
      var s = rows[startIdx].spo2,
        h = rows[startIdx].hr,
        len = 1,
        k = startIdx + dir;
      while (k >= 0 && k < n && rows[k].spo2 === s && rows[k].hr === h) {
        len++;
        k += dir;
      }
      return len;
    }

    // ── HEAD: frozen run from row 0, ended by an upward-SpO2 / big-ΔHR lock-on step ──
    var head = 0,
      hlen = frozenRunLen(0, +1);
    if (hlen >= MIN && hlen <= MAX && hlen < n) {
      /* A STEP NEEDS BOTH SAMPLES. `null - 95` is -95 and `95 - null` is 95 — either invents a step
         far past the threshold and would trim a head that was never shown to lock on. No step is
         detectable across a hole, so none is claimed. */
      var _a = rows[hlen],
        _b = rows[hlen - 1];
      if (_has(_a.spo2) && _has(_b.spo2) && _has(_a.hr) && _has(_b.hr)) {
        var dS = _a.spo2 - _b.spo2; // SpO2 step up = perfusion lock
        var dH = Math.abs(_a.hr - _b.hr);
        if (dS >= SPO2_STEP || dH >= HR_STEP) head = hlen;
      }
    }

    // ── TAIL: frozen run ending at the last row, ENTERED via an abrupt step down ──
    var tail = 0,
      tlen = frozenRunLen(n - 1, -1);
    if (tlen >= MIN && tlen <= MAX && tlen < n - head) {
      var pre = rows[n - 1 - tlen],
        first = rows[n - tlen];
      // Same rule as the head: a step into the placeholder run is only a step if both ends were read.
      var _tailOk = _has(pre.spo2) && _has(first.spo2) && _has(pre.hr) && _has(first.hr);
      var dS2 = _tailOk ? pre.spo2 - first.spo2 : 0; // step DOWN into placeholder
      var dH2 = _tailOk ? Math.abs(pre.hr - first.hr) : 0;
      if (dS2 >= SPO2_STEP || dH2 >= HR_STEP) tail = tlen;
    }

    // ── FLOOR guard: never leave fewer than FLOOR rows (favor the head trim) ──
    if (n - head - tail < FLOOR) {
      if (n - head < FLOOR) head = Math.max(0, n - FLOOR);
      tail = Math.max(0, Math.min(tail, n - head - FLOOR));
    }

    if (tail) rows.splice(n - tail, tail); // splice tail first (original-n indices unaffected by head splice)
    if (head) rows.splice(0, head);
    return { head: head, tail: tail };
  }

  // Two-tier filter:
  //   Hard:  any 1-sample HR rise ≥ 20 BPM  → always artifact (physiologically impossible)
  //   Soft:  any 1-sample HR rise ≥ 15 BPM  within ±2 min of a clock hour → clock-aligned artifact
  //          (catches slower-ramp firmware cycles that don't trip the hard threshold)
  // OXYDEX-HR-ARTIFACT-RUNAWAY-FIX (2026-07-03, user-reported "100 bpm all night"): the recovery
  // search below used to run UNBOUNDED — if the signal never wandered back within RECOV of the
  // pre-jump `baseline`, every remaining row got overwritten with that one stale anchor, all the way
  // to the end of the recording. That anchor is often ITSELF the bad reading (an O2Ring warm-up /
  // contact-settling transient before the finger/ear clip seats — the first jump is usually seen in
  // the opening seconds), or the jump is a genuine sustained transition (e.g. awake→sleep HR drop)
  // that simply never returns near the pre-transition level. Either way, one early 1-sample trigger
  // could silently replace an entire multi-hour night with a flat, wrong number (observed: 22083 of
  // 22108 samples clamped to a flat 100 bpm, against the SAME night's independent ECGDex-measured
  // 48.4 bpm). HR_ARTIFACT_MAX_RUN_SEC bounds the search: if recovery hasn't arrived within that many
  // seconds, stop trusting the anchor and let the raw values stand — mirrors ECGDex's local-median
  // beat correction, which is bounded by construction (DEX-DSP-AUDIT-BEATS-ARTIFACT.md), and the
  // ECG-RPEAK-SEED-FIX precedent for a startup transient poisoning a whole-night detector.
  function cleanArtifactHR(rows) {
    var n = rows.length,
      cleaned = 0;
    var HARD = CFG.HR_ARTIFACT_JUMP;
    var SOFT = CFG.HR_ARTIFACT_JUMP_SOFT;
    var RECOV = HARD / 2;
    var MAX_RUN = CFG.HR_ARTIFACT_MAX_RUN_SEC; // O2Ring is ~1 Hz, so this doubles as a sample count
    var i = 1;
    while (i < n) {
      /* An artifact is a STEP in HR. Across a hole the subtraction invents one the size of the present
         sample, which would flag a clean night as artifactual and then scan forward for a recovery
         that never happened. The pair is skipped; the next pair is judged on its own. */
      if (!_has(rows[i].hr) || !_has(rows[i - 1].hr)) {
        i++;
        continue;
      }
      var rise = rows[i].hr - rows[i - 1].hr;
      var isHard = Math.abs(rise) >= HARD; // catch both sudden rises AND drops
      var isSoft = false;
      if (!isHard && rise >= SOFT) {
        var t = rows[i].t,
          minsec = t.getUTCMinutes() + t.getUTCSeconds() / 60;
        isSoft = minsec <= 2 || minsec >= 58; // v14: full ±2min at ANY clock hour
      }
      if (isHard || isSoft) {
        var baseline = rows[i - 1].hr,
          j = i;
        // For rises: recover when HR returns within RECOV of baseline
        // For drops: recover when HR returns within RECOV of baseline (above baseline-RECOV)
        var isRise = rise > 0;
        /* 🔴 MISSED BY #3427 AND IT FABRICATES — found by re-counting the sites on main after that PR
           merged, not by reading the diff. The DROP branch tests `rows[j].hr < baseline - RECOV`, and
           `null < baseline - RECOV` is TRUE, so the recovery walk stepped THROUGH every hole and
           extended the artifact run — cleaning real heart rate either side of a dropout as though it
           were one long artifact. The walk now stops at a hole: the run is as long as it was observed
           to be, which is the same rule the head/tail step guards follow. */
        while (j < n && j - i < MAX_RUN && _has(rows[j].hr) && (isRise ? rows[j].hr > baseline + RECOV : rows[j].hr < baseline - RECOV)) {
          j++;
        }
        if (j - i >= MAX_RUN) {
          // Recovery never arrived within a plausible artifact duration — the anchor itself was bad, or
          // this is a real sustained transition. Bail WITHOUT clamping; resume scanning from j so a
          // genuinely new jump later on can still be caught against the (now-current) level.
          i = j;
        } else {
          for (var k = i; k < j; k++) {
            rows[k].hr = baseline;
            rows[k].hrArtifact = true;
            cleaned++;
          }
          i = j > i ? j : i + 1; // defensive: guarantee progress even if SOFT ≤ RECOV is ever configured
        }
      } else {
        i++;
      }
    }
    return cleaned;
  }

  /* The ring counts each beat twice for 8 to 45 s: the rate ramps up, holds near 2x, and ramps back, with
     the finger still. The ramp is under cleanArtifactHR's one-sample bars, so both filters passed it and
     detectSpikes listed it as an arousal (61 of 95 spikes over 22 nights, 2026-08-06 to 08-29).
     The raw finger PPG of the same ring keeps the true rate through it, so the rate was never measured:
     the samples become null, not the baseline. Clock position is not read: a real arousal near an hour
     must survive. Motion must be PRESENT and zero; a file with no motion column cannot show a still
     finger, so nothing is nulled there. Returns the count of samples nulled. */
  function nullDoubledPulse(rows) {
    const n = rows.length;
    const med = (v) => v.slice().sort((x, y) => x - y)[v.length >> 1];
    const present = (lo, hi) => {
      const out = [];
      for (let k = Math.max(0, lo); k < Math.min(n, hi); k++) if (_has(rows[k].hr)) out.push(rows[k].hr);
      return out;
    };
    let nulled = 0;
    let resume = 1;
    for (let i = 1; i < n; i++) {
      if (i < resume || !_has(rows[i].hr) || !_has(rows[i - 1].hr)) continue;
      if (rows[i].hr - rows[i - 1].hr < CFG.HR_DOUBLED_MIN_RISE) continue;
      const before = present(i - 60, i - 10);
      if (before.length < 30) continue;
      const base = med(before);
      const settled = base * 1.1;
      let from = i;
      while (from > 0 && i - from < 30 && _has(rows[from - 1].hr) && rows[from - 1].hr > settled) from--;
      let to = i;
      while (to < n && to - from <= CFG.HR_DOUBLED_MAX_SEC && (!_has(rows[to].hr) || rows[to].hr > settled)) to++;
      if (to >= n || to - from > CFG.HR_DOUBLED_MAX_SEC) continue; // no observed return
      const ratio = Math.max(...present(from, to)) / base;
      if (ratio < CFG.HR_DOUBLED_MIN_RATIO || ratio > CFG.HR_DOUBLED_MAX_RATIO) continue;
      let still = true;
      for (let k = from; k < to; k++) if (rows[k].motion !== 0) still = false;
      if (!still) continue;
      const after = present(to, to + 20);
      if (after.length < 10 || med(after) > base * 1.12) continue;
      for (let k = from; k < to; k++) {
        if (!_has(rows[k].hr)) continue;
        rows[k].hr = null;
        rows[k].hrArtifact = true;
        rows[k].hrWithheld = 'pulse-doubled';
        nulled++;
      }
      resume = to;
    }
    return nulled;
  }

  /* One entry per run of adjacent rows withheld for one reason. */
  function oxyWithheldSpans(rows) {
    const out = [];
    let open = null;
    for (const r of rows) {
      if (!r.hrWithheld) {
        open = null;
        continue;
      }
      if (!open || open.reason !== r.hrWithheld) {
        open = { reason: r.hrWithheld, startMs: r.tMs, endMs: r.tMs, n: 0 };
        out.push(open);
      }
      open.endMs = r.tMs;
      open.n++;
    }
    return out;
  }

  // Post-spike-detection clock filter: removes spikes whose timestamp falls within
  // ±2 min of ANY clock hour (the :58–:02 window — v14; no hour gate, matching
  // cleanArtifactHR's soft-artifact rule). Catches gradual-ramp artifacts that the
  // single-sample HR cleaner cannot see.
  /* Reject the O2Ring's firmware HR artifact by WHAT IT IS, not by WHEN IT HAPPENS.
     (O2RING-HOURLY-HR-ARTIFACT-2026-08-02-BRIEF; vendor-confirmed by Wellue 2026-05-14 as a
     timer-driven routine that transiently double-counts cardiac cycles.)

     The previous rule dropped every spike landing within ±2 min of a clock hour — the vendor's own
     advice, and the obvious thing to do before the mechanism was understood. Measured across the
     corpus's 37 O2Ring nights (79 detected spikes; "artifact" = an onset no heart can produce):

         rule                    artifacts missed    GENUINE AROUSALS DELETED
         ±2 min clock window      1 of 44             11 of 35   (31 %)
         onset ≥ 15 BPM/s         0 of 44              0 of 35

     ±4 minutes of every hour is 6.7 % of the night, so the window rule was discarding real events for
     the crime of occurring near a clock hour — and still missed an artifact that drifted outside it.
     The onset test is what actually distinguishes them: a heart cannot gain 20 BPM in one second, an
     algorithm double-counting cycles can. Genuine arousals on post-firmware-fix nights top out at
     7 BPM/s (13 spikes, ≥2026-05-28) — that control is the non-circular evidence, since on the
     affected nights "impossible onset" is the definition of artifact rather than an independent test.

     `clockAligned` is still computed and reported, because the hourly pattern is the signature that
     identified this in the first place — but it is EVIDENCE, never the criterion. */
  function filterArtifactSpikes(spikes) {
    /* This is also the boundary between DETECTION INTERNALS and what the rest of the system sees.
       `onsetRise`/`clockAligned`/`artifact`/`artifactReason` are why a spike was judged; they are not
       properties of a surviving arousal, and every survivor carries `artifact:false` by construction —
       zero information, serialized into `hr_spikes.events` for every consumer forever. So the survivor
       keeps its original shape EXACTLY (which also means this change moves no export byte), and the
       verdict is published once per night as `stats.artifactSpikesRemoved` instead. */
    if (!spikes) return null; // an unmeasured pulse stays unmeasured
    var kept = [];
    for (var i = 0; i < spikes.length; i++) {
      var sp = spikes[i];
      if (sp.artifact) continue;
      kept.push({ time: sp.time, baseline: sp.baseline, peak: sp.peak, duration: sp.duration, spo2: sp.spo2, mfm: sp.mfm });
    }
    return kept;
  }

  // ═══════════════════════════════════════════════════════════════
  // v20.2: 15 NEW METRICS
  // ═══════════════════════════════════════════════════════════════

  // ── SpO2 Pattern ───────────────────────────────────────────────

  // CT<94: cumulative seconds and % below 94% SpO2
  /* ── §∅ · THE PRESENCE TEST THE 13 GUARDS SHARE ────────────────────────────────────────────────
     Since 2026-10-11 a row carries `spo2`/`hr` as `null` when the device wrote its `'- -'` no-reading
     (#3408), so every comparison and delta over a row value needs one. `OXYDEX-SPO2-SERIES` states the
     contract these consumers must honour: "a second the device never reported is `null` — not `0`,
     which reads as the most severe desaturation physically possible, and not the previous value, which
     reads as stable oxygen."
     🔴 THE COERCION DIRECTION DECIDES THE SEVERITY, and it is worth stating once rather than at each
     site: `null` becomes 0, so `null < threshold` is TRUE and FABRICATES a low reading, while
     `null > threshold` is FALSE and merely UNDER-COUNTS. Both are guarded below; the first class is
     why this unit exists.
     Two REMEDIES, chosen per site and never interchangeably:
       · a DELTA across a hole is not a delta — skip the pair (`frozenRunLen`'s step, `cleanArtifactHR`,
         `computeHRAsymmetry`). A subtraction with one absent operand invents a step the size of the
         present value.
       · a RUN across a hole is not a run — BREAK it (`detectOscillations`, `computeSpO2Ceiling`,
         `detectSpikes`' sustain, the spike recovery walks). Skipping would silently join two runs
         either side of a dropout and report one longer event, which is the owner's 2026-09-17 ruling:
         a discontinuity refuses, reduced coverage annotates. */
  const _has = (v) => v != null && isFinite(v);

  function computeCT94(rows) {
    var n = rows.length;
    if (n < 60) return null;
    var ct94s = 0,
      measured = 0;
    for (var i = 0; i < n; i++) {
      // §∅ — same defect as `computeCTprecise` above: `null < 94` is TRUE, so every absent second
      // counted as time below 94 %. Latent until #3408 carried the absent rows; see that comment.
      if (rows[i].spo2 == null || !isFinite(rows[i].spo2)) continue;
      measured++;
      if (rows[i].spo2 < 94) ct94s++;
    }
    /* THE DENOMINATOR IS MEASURED SECONDS, not rows. `n` is `rows.length`, which equalled the measured
       count only while absences were deleted — the same accident ODI's denominator relied on (#3408).
       With absences carried, dividing by `n` under-reports the percentage by the dropout fraction.
       Null when nothing was measured: a percentage of no measurements is not 0 %. */
    return { ct94Sec: measured > 0 ? ct94s : null, ct94Pct: measured > 0 ? +((ct94s / measured) * 100).toFixed(2) : null };
  }

  // SpO2 dip and recovery slopes + MODL + desaturation clustering
  // Builds nadir events inline (same ODI-4 rolling-window logic as computeSpO2Advanced)
  /* ── THE ODI CRITERION, RESOLVED IN ONE PLACE (residue 2026-09-13-odi-threshold-has-no-injection-point)
     `DexKernel.K` is FROZEN and stays frozen: assigning `K.ODI_DROP` throws, which is right for a clinical
     constant nobody should retune by accident. What was missing was a way to ASK for another criterion
     without editing source, so no tool could measure the SHIPPED index — the one `processNight` publishes,
     after gating, artifact handling and its own denominator — under an alternative threshold. Measured over
     99 SHHS1 records: the raw detector at the shipped parameter values gives a median 9.12 events/h against
     the 2.70 `processNight` publishes, a 3.38x gap, so a sweep over `detectDesatEvents` is not a sweep of the
     shipped index and must never be quoted as one.
     Every helper in the ODI family now takes the criterion as its LAST, OPTIONAL argument. Absent (or null)
     means the frozen kernel constant, so a call written before the argument existed computes exactly what it
     computed before — that is what keeps the committed fixtures byte-identical. The VALIDATION lives in
     `processNight` (the public entry), not here: a helper called directly is the caller's own business. */
  function _odiDropOf(v) {
    return v == null ? DexKernel.K.ODI_DROP : v;
  }

  function computeDesatSlopes(rows, blArr, odiDrop) {
    var n = rows.length;
    if (n < 60) return null;
    var spo2 = rows.map(function (r) {
      return r.spo2;
    });

    // Unified: ONE ceiling-baseline detection (DEX-EVENT-UNIFY Task A). §3 close-mode: ODI-4 entry +
    // anti-chatter HYSTERESIS close (no exitPct) — the SATELLITE set (slopes/MODL/clustering); chatter-
    // merging is desirable here, so this is intentionally NOT event-for-event with the simple-close
    // headline ODI-4 count. §1: shared p90-ceiling blArr threaded (bit-identical, one walk not many).
    var events = detectDesatEvents(spo2, { dropPct: _odiDropOf(odiDrop), blArr: blArr });

    if (!events.length)
      return {
        modl: null,
        meanDipSlope: null,
        meanDipSlopeN: 0,
        meanRecSlope: null,
        meanRecSlopeN: 0,
        clusteringIdx: null,
        firstHalfNadirs: 0,
        lastHalfNadirs: 0
      };

    // MODL: mean SpO2 of all samples inside dip events
    var dipSamples = [];
    events.forEach(function (e) {
      for (var i = e.startIdx; i <= e.endIdx; i++) dipSamples.push(spo2[i]);
    });
    var modl = dipSamples.length
      ? +(
          dipSamples.reduce(function (a, b) {
            return a + b;
          }, 0) / dipSamples.length
        ).toFixed(2)
      : null;

    // Slopes. An event whose fall nobody saw start has no dip slope, so this mean carries its own n too.
    var _dipMeasured = events.filter(function (e) {
      return e.dipSlope != null;
    });
    var meanDipSlope = _dipMeasured.length
      ? +(
          _dipMeasured.reduce(function (a, e) {
            return a + e.dipSlope;
          }, 0) / _dipMeasured.length
        ).toFixed(3)
      : null;
    var meanDipSlopeN = _dipMeasured.length;
    /* ⚠️ OVER THE MEASURED EVENTS, WITH ITS n BESIDE IT. A terminal event has no observed
       resaturation (`recSlope: null`), and folding that in as 0 is the §∅ fabrication one layer up:
       the mean would report a recovery nobody watched. Reduced COVERAGE annotates — the value stands
       with `meanRecSlopeN` saying how many events it is over — while a mean of NOTHING refuses. */
    var _recMeasured = events.filter(function (e) {
      return e.recSlope != null;
    });
    var meanRecSlope = _recMeasured.length
      ? +(
          _recMeasured.reduce(function (a, e) {
            return a + e.recSlope;
          }, 0) / _recMeasured.length
        ).toFixed(3)
      : null;
    var meanRecSlopeN = _recMeasured.length;

    // Clustering: first-half vs last-half of recording
    var midIdx = Math.floor(n / 2);
    var firstH = events.filter(function (e) {
      return e.nadirIdx < midIdx;
    }).length;
    var lastH = events.filter(function (e) {
      return e.nadirIdx >= midIdx;
    }).length;
    var total = firstH + lastH;
    var clusteringIdx = total > 0 ? +(lastH / total).toFixed(2) : null; // >0.6 = REM-concentrated

    return {
      modl: modl,
      meanDipSlope: meanDipSlope,
      meanDipSlopeN: meanDipSlopeN,
      meanRecSlope: meanRecSlope,
      meanRecSlopeN: meanRecSlopeN,
      clusteringIdx: clusteringIdx,
      firstHalfNadirs: firstH,
      lastHalfNadirs: lastH
    };
  }

  // ── Periodic Breathing Characterisation ────────────────────────

  function computePBmetrics(rows, osc) {
    var n = rows.length;
    if (!osc || osc.episodeCount < 1)
      return {
        pbCycleLen: null,
        pbCycleLenSD: null,
        pbAmplitude: null,
        pbLoad: null,
        pbFirstThirdRatio: null,
        pbEarlyCount: 0,
        pbLateCount: 0
      };
    var spo2 = rows.map(function (r) {
      return r.spo2;
    });
    var WIN = CFG.OSC_WINDOW_SEC; // 5-min windows (same as oscillation detection — single source: CFG)
    var THRESH = CFG.SPO2_OSC_THRESHOLD;

    // Re-detect crossing times to compute inter-crossing intervals
    var crossingTimes = [];
    var amplitudes = [];
    /* §∅ N1-09 — ONE ABSENT SECOND INVENTED A PERIODIC-BREATHING EPISODE (residue
       2026-11-15-oxydex-pbmetrics-one-null-invents-a-cycle). Three coercions sit in this one window
       loop, all of them the same `null → 0`:
         · `segMean` summed holes as 0 % and fell under THRESH, so a window with dropout entered the
           loop as an OSCILLATING window;
         · `seg[i] < THRESH` is TRUE for a hole, so each absent second registered as a downward
           crossing and `crossingTimes` filled with transitions nobody recorded — the invented
           298-second cycle in the row above;
         · `Math.min.apply(null, seg)` reads a hole as 0, so `mx - mn` published an amplitude of the
           whole saturation, the measured 97.
       The window mean and the amplitude are over the samples that EXIST, under this file's 60-sample
       support floor for a statistic over this column. The crossing walk SKIPS THE PAIR at a hole and
       leaves `lastDir` alone: a crossing is a statement about two adjacent seconds, so across a hole
       the transition was never observed — but `lastDir` records the side the signal was last seen on,
       which a gap does not change, and resetting it would have manufactured a crossing at the first
       measured sample after every dropout. */
    var PB_MIN_MEASURED = 60;
    for (var w = 0; w + WIN <= n; w += WIN) {
      var seg = spo2.slice(w, w + WIN);
      var _segStat = _avgPresent(seg);
      if (!_segStat || _segStat.n < PB_MIN_MEASURED) continue;
      if (_segStat.mean >= THRESH) continue; // not an oscillating window
      var _lastCross = -1,
        lastDir = 0,
        localCross = [];
      for (var i = 1; i < seg.length; i++) {
        if (!_has(seg[i])) continue;
        var dir = seg[i] > THRESH ? 1 : seg[i] < THRESH ? -1 : 0;
        if (dir !== lastDir && dir !== 0) {
          localCross.push(w + i);
          _lastCross = w + i;
          lastDir = dir;
        }
      }
      if (localCross.length >= 2) crossingTimes = crossingTimes.concat(localCross);
      // Amplitude: max - min within window, over the measured samples
      var _segMeas = seg.filter(_has);
      amplitudes.push(Math.max.apply(null, _segMeas) - Math.min.apply(null, _segMeas));
    }

    // PB cycle length: mean interval between consecutive crossings (full cycle = 2 crossings)
    var intervals = [];
    for (var i = 1; i < crossingTimes.length; i++) {
      var iv = crossingTimes[i] - crossingTimes[i - 1];
      // ⚠️ `iv < 300` IS COUPLED TO `WIN` (= CFG.OSC_WINDOW_SEC = 300) AND MUST TRACK IT.
      // `crossingTimes` is concatenated across windows while non-oscillating windows are skipped
      // above, so two consecutive entries can sit either side of a skipped stretch. Straddling a whole
      // skipped window forces `iv` past the window width, which is why this bound catches every such
      // pair — measured 2026-08-17 on 61 real nights: 184 of 2438 intervals straddle a skipped window,
      // and 0 survive this guard. That is structural, not luck. Raise `OSC_WINDOW_SEC` without raising
      // this and gap-spanning pairs start being recorded as cycles across stretches already judged
      // non-oscillating. (OXYDEX-PB-DETECTOR-FOLLOWUPS §6.)
      if (iv > 5 && iv < 300) intervals.push(iv); // sanity: 5s–300s
    }
    // Full cycle = 2 half-cycles.
    // ⚠️ THIS IS A SLIDING VIEW: `.length` IS NOT THE NUMBER OF CYCLES. Each entry shares a half-cycle
    // with its neighbour, so `k` true cycles produce `2k − 1` entries (2 → 3, 3 → 5, 10 → 19). That is
    // harmless for what reads it here — the mean and SD below are unaffected (measured: SD 1.43 sliding
    // vs 1.41 disjoint) — but it is a trap for any future "≥ N consecutive cycles" test, which is
    // exactly the criterion AASM states and exactly what `detectSpO2Periodicity` needed; that function
    // pairs DISJOINTLY (`j += 2`) for this reason. If you need a cycle COUNT, do not use this array's
    // length. (OXYDEX-PB-DETECTOR-FOLLOWUPS §1.)
    var cycleIntervals = [];
    for (var i = 0; i + 1 < intervals.length; i++) cycleIntervals.push(intervals[i] + intervals[i + 1]);

    var pbCycleLen = cycleIntervals.length
      ? +(
          cycleIntervals.reduce(function (a, b) {
            return a + b;
          }, 0) / cycleIntervals.length
        ).toFixed(1)
      : null;

    var pbCycleLenSD = null;
    if (cycleIntervals.length > 1) {
      var mean =
        cycleIntervals.reduce(function (a, b) {
          return a + b;
        }, 0) / cycleIntervals.length;
      var variance =
        cycleIntervals.reduce(function (a, b) {
          return a + (b - mean) * (b - mean);
        }, 0) / cycleIntervals.length;
      pbCycleLenSD = +Math.sqrt(variance).toFixed(1);
    }

    var pbAmplitude = amplitudes.length
      ? +(
          amplitudes.reduce(function (a, b) {
            return a + b;
          }, 0) / amplitudes.length
        ).toFixed(2)
      : null;

    // PB Load: episodeCount × amplitude × estimated mean cycle length / 60 (per hour)
    var durationHr = n / 3600;
    var pbLoad = pbCycleLen && pbAmplitude && durationHr > 0 ? +((osc.episodeCount * pbAmplitude * (pbCycleLen / 60)) / durationHr).toFixed(3) : null;

    // Distribution: first-third vs last-third
    var t1 = Math.floor(n / 3),
      t2 = Math.floor((2 * n) / 3);
    var earlyCount = crossingTimes.filter(function (t) {
      return t < t1;
    }).length;
    var lateCount = crossingTimes.filter(function (t) {
      return t >= t2;
    }).length;
    var total = earlyCount + lateCount;
    var pbFirstThirdRatio = total > 0 ? +(earlyCount / total).toFixed(2) : null; // <0.4 = late/REM dominant

    return { pbCycleLen: pbCycleLen, pbCycleLenSD: pbCycleLenSD, pbAmplitude: pbAmplitude, pbLoad: pbLoad, pbFirstThirdRatio: pbFirstThirdRatio, pbEarlyCount: earlyCount, pbLateCount: lateCount };
  }

  // ── Sleep Architecture Proxies ─────────────────────────────────

  function computeSleepArch(rows) {
    var n = rows.length;
    if (n < 600) return null;
    var WIN = 60; // 1-min HR stability window
    /* §∅ — the support floor for ONE stability window. `rows[].hr` is `null` wherever the binner
       measured under 60 covered seconds (see the `hr: null` producer at the bottom of this module),
       and an SD over three measured seconds is below 5 bpm by construction, so without a floor a
       mostly-absent window declares sleep onset. Two thirds of the window must have been measured
       for the window to describe a stretch of signal; below that the search moves on and declares
       nothing. */
    var ARCH_ONSET_MIN_N = 40;

    // Sleep onset: first WIN-second window with HR SD < 5 bpm
    var solMin = null,
      onsetIdx = 0;
    for (var i = 0; i + WIN <= n; i++) {
      /* §∅ — `null + n` IS `n` IN JAVASCRIPT, so every absent second used to enter this mean and
         this SD as 0 BPM. A hole dragged the mean toward zero AND shrank the SD, and `sd < 5` is
         the onset test itself: the dropout declared the onset. The mean and the SD are now taken
         over the MEASURED members only, with the floor above standing in for the absence. */
      var seg = [];
      for (var s = i; s < i + WIN; s++) if (_has(rows[s].hr)) seg.push(rows[s].hr);
      if (seg.length < ARCH_ONSET_MIN_N) continue;
      var mean =
        seg.reduce(function (a, b) {
          return a + b;
        }, 0) / seg.length;
      var sd = Math.sqrt(
        seg.reduce(function (a, b) {
          return a + (b - mean) * (b - mean);
        }, 0) / seg.length
      );
      if (sd < 5) {
        solMin = +(i / 60).toFixed(1);
        onsetIdx = i;
        break;
      }
    }

    // WASO: motion-flagged samples AFTER sleep onset only
    // v22.15 fix: guard against onsetIdx=0 fallback when onset is undetectable;
    // return null so UI correctly shows '—' instead of inflated whole-recording value.
    var wasoMin =
      solMin !== null
        ? +(
            rows.slice(onsetIdx).filter(function (r) {
              return r.motion > 0;
            }).length / 60
          ).toFixed(1)
        : null;

    // Ultradian cycle count: HR valleys separated by 60–120 min
    // 5-min centered rolling mean of HR — O(n) sliding window
    // v22.15 fix: previous trailing window displaced valley indices ~150s forward;
    // centered window aligns hrSmooth[i] with the midpoint of its contributing samples.
    var hrSmooth = new Array(n);
    var SMOOTH = 300,
      HALF = Math.floor(SMOOTH / 2);
    var rSum = 0,
      rCnt = 0;
    /* §∅ — the running sum carries the MEASURED members only: an absent second added 0 BPM to
       `rSum` while `rCnt` still counted it, so each hole pulled the 5-minute mean toward zero and
       manufactured a valley. The window is symmetric — an index is added when it enters and
       subtracted when it leaves, under the same `_has` test — so `rCnt` is the measured count of
       the window, never its width. `HALF` measured seconds of the 300 are this mean's support
       floor; on a hole-free night every index clears it (the smallest window, at i = 0, holds
       HALF + 1), so the floor refuses the sparse window and changes nothing else. */
    var SMOOTH_MIN_N = HALF;
    // Prime the first half-window
    for (var j = 0; j < Math.min(HALF, n); j++) {
      if (_has(rows[j].hr)) {
        rSum += rows[j].hr;
        rCnt++;
      }
    }
    for (var i = 0; i < n; i++) {
      // Add the right edge of the centered window as i advances
      var rEdge = i + HALF;
      if (rEdge < n && _has(rows[rEdge].hr)) {
        rSum += rows[rEdge].hr;
        rCnt++;
      }
      // Remove the left edge that has fallen out of the window
      var lEdge = i - HALF - 1;
      if (lEdge >= 0 && _has(rows[lEdge].hr)) {
        rSum -= rows[lEdge].hr;
        rCnt--;
      }
      hrSmooth[i] = rCnt >= SMOOTH_MIN_N ? rSum / rCnt : null;
    }
    var valleys = [];
    var MIN_SEP = 3600; // 60 min minimum between valleys
    for (var i = 150; i < n - 150; i++) {
      /* §∅ — all three members must have been measured. `null < 55` is TRUE (`null` coerces to 0),
         so an unmeasured neighbour used to make its index a valley, and an unmeasured centre used
         to be a valley against both. An absent member is not a comparison. */
      if (!_has(hrSmooth[i]) || !_has(hrSmooth[i - 150]) || !_has(hrSmooth[i + 150])) continue;
      if (hrSmooth[i] < hrSmooth[i - 150] && hrSmooth[i] < hrSmooth[i + 150]) {
        if (!valleys.length || i - valleys[valleys.length - 1] >= MIN_SEP) {
          valleys.push(i);
        }
      }
    }
    var ultradianCycles = Math.max(0, valleys.length - 1); // count intervals between valleys

    return { wasoMin: wasoMin, solMin: solMin, ultradianCycles: ultradianCycles, ultradianValleys: valleys.length };
  }

  // ── ODI-1 ──────────────────────────────────────────────────────

  function computeODI1(rows, blArr) {
    var n = rows.length;
    /* §∅ — TOO SHORT TO COMPUTE IS NOT "NO EVENTS". A recording under 60 samples cannot yield an
       ODI-1 at all, and returning a rate of 0 published the healthiest possible index for a night
       that was never long enough to index. `computeSpO2Percentiles` nine lines below carries the
       IDENTICAL `n < 60` precondition and already returns null — two functions, one guard, opposite
       answers, in the same file. Absent input refuses (§∅ 2026-09-17).
       Every consumer is already written for it: `computeNightExtras` tests `odi1.odi1Rate > 0`
       before taking the ODI-4/ODI-1 ratio, and `computeODRI` opens with `if (!odi1 || !odi3) return
       null`. The score push is the one that was not, and is guarded here. */
    if (n < 60) return null;
    var spo2 = rows.map(function (r) {
      return r.spo2;
    });
    // ODI-1 keeps its definitional 1% entry + shallow 0.5% re-rise exit and counts every
    // qualifying dip (minSec:0, no 10s floor) — but now shares the ONE ceiling-baseline
    // primitive instead of a private trailing-mean loop. (DEX-EVENT-UNIFY Task A)
    var events = detectDesatEvents(spo2, { dropPct: 1, exitPct: 0.5, minSec: 0, blArr: blArr, twoSides: false }).length;
    /* THE BASE IS THE MEASURED SAMPLES, as ODI-3 and ODI-4 already take it (`_measuredN`). A row
       carrying no SpO₂ is an hour nobody measured, and dividing by the row count made ODI-1 a rate
       over time the sensor never saw (Tern batch 56, B3). `_oxyLookedSec` adds the short absences. */
    var durationHr = _oxyLookedSec(rows).sec / 3600;
    /* §∅ — the second fabrication in the same function: a per-hour RATE with no duration to divide
       by is undefined, not zero. The event COUNT survives — it was really counted. */
    return { odi1Rate: durationHr > 0 ? +(events / durationHr).toFixed(1) : null, odi1Total: events };
  }

  // ── Literature Scores ──────────────────────────────────────────

  // Oximetry grade 1-4 from ODI-4 and CT<90 (after the McGill criteria, Nixon 2004; not that score).
  // The labels name which limits the night passed. They are no clinical grade (#25122, card 1).
  // Grade 1: ODI-4 < 5, CT<90 < 1min
  // Grade 2: ODI-4 5-15 OR CT<90 1-5min
  // Grade 3: ODI-4 > 15 OR CT<90 > 5min, one criterion
  // Grade 4: both criteria exceeded
  function computeMOS(odi4Rate, ct90Sec) {
    /* ∅ `null >= K` is false and `null / 60` is 0, so an absent ODI-4 and an absent CT90 fell
       through every branch to score 1 — "Normal". A McGill grade of Normal is a CLINICAL claim, and
       this one was made about a night neither input described. Refuse if EITHER is absent: the
       Normal verdict specifically requires knowing that BOTH are low, and over-refusing is the safe
       direction here (the consumer at `oxydex-render.js:321` already tests `mos.mos != null`). */
    if (odi4Rate == null || ct90Sec == null) return { mos: null, mosLabel: null, reason: 'inputs-absent' };
    var ct90Min = ct90Sec / 60;
    var odiHigh = odi4Rate >= DexKernel.K.MOS_LONG;
    var ctHigh = ct90Min >= 5;
    var odiMod = odi4Rate >= DexKernel.K.MOS_SHORT;
    var ctMod = ct90Min >= 1;
    var score;
    if (odiHigh && ctHigh) score = 4;
    else if (odiHigh || ctHigh) score = 3;
    else if (odiMod || ctMod) score = 2;
    else score = 1;
    /* The tests above read "at or over" (>=), so the words say "at or over" too (#25275 §1). */
    var labels = ['', 'both under the lower limits', 'one or both at or over the lower limit', 'one at or over the upper limit', 'both at or over the upper limit'];
    return { mos: score, mosLabel: labels[score] };
  }

  // AHI estimates
  function computeAHIestimates(odi4Rate, odi3Rate, desSevRate, t95Pct) {
    // ODI-4 as AHI surrogate: AHI_est ≈ ODI-4 × 1.1 (ODI-4 is a widely-used oximetry AHI
    // surrogate; this conservative constant is OxyDex's). RE-EXAMINED after the v22.36 ceiling-
    // baseline fix removed the severity-proportional ODI undercount (OXYDEX-ODI-CEILING-FIX-
    // BRIEF.md §2c): on the v1.6 20k-cohort the residual through-origin relation is
    // truth-AHI ≈ 1.4 × ODI-4 — i.e. with the corrected detector ODI-4 still modestly
    // UNDER-represents planted AHI (expected: not every scored hypopnea desaturates ≥4%),
    // so the feared over-shoot did NOT materialize. Per the brief's guardrail (do not tune
    // the surrogate to chase the simulator), ×1.1 is retained UNCHANGED — conservative and
    // literature-consistent — rather than inflated to the synthetic-only slope.
    /* `null * 1.1` is 0, so an absent ODI-4 published an AHI estimate of 0.0 — the most reassuring
       possible reading of a measurement that never happened. */
    var ahiODI4 = odi4Rate == null ? null : +(odi4Rate * 1.1).toFixed(1);
    // Internal linear model (concept per Kulkas 2013 DesSev): AHI ≈ 0.8×ODI3 + 0.6×DesSev + 0.15×T95 − 1.2
    /* REFUSE rather than treat an absent term as zero (§2.6). `0.6 * null` is 0 in JS, so an
       unmeasured DesSev silently vanished from the sum and the estimate came out LOW — the
       reassuring direction, from missing data. Each estimate refuses only on the inputs it
       actually uses, so a missing DesSev does not take ahiODI4 down with it. */
    var ahiKulkas = odi3Rate == null || desSevRate == null || t95Pct == null ? null : Math.max(0, +(0.8 * odi3Rate + 0.6 * desSevRate + 0.15 * t95Pct - 1.2).toFixed(1));
    return { ahiODI4: ahiODI4, ahiKulkas: ahiKulkas };
  }

  /* ── The Lapat estimate, arm A2a (Planicka 2026, Lapat 0.2.1, doi:10.5281/zenodo.25362340) ───────
     AHI = max(0, expm1(c0 + c1 · log1p(odi3uRate))). The term counts ALL 3 % events per measured hour,
     with no artifact gate. The exported `odi3` is the GATED count, so it is a different number, and the
     published coefficients do not apply to it.
     Formula object `apnoea/objects/A2a.json`, hash 66af900b1abc17cf…, `coef_hex` 0x1.495cc11383285p-1 and
     0x1.c095151507081p-1. JavaScript has no hex float literal, so the decimal pair stands here, and a
     test proves that the two pairs are the same doubles. `coef` is a parameter for that test.
     The value has no rounding, as in the published code. A surface rounds it.
     LIMITS (Lapat model card): it reads high in the mild bands, and low at 30 per hour or more. The fit
     and the test used clinic oximeters on adults, so no published figure covers a ring. The formula
     assumes at least 2 h of measured oximetry; a shorter night keeps its value and shows its span (§∅). */
  var LAPAT_A2A_COEF = [0.6432857834166305, 0.8761374080818457];

  function computeLapatA2a(odi3uRate, coef) {
    var c = coef === undefined ? LAPAT_A2A_COEF : coef;
    if (odi3uRate == null || !isFinite(odi3uRate)) return { ahi: null, reason: 'odi3-absent' };
    if (!c || c.length !== 2 || !isFinite(c[0]) || !isFinite(c[1])) return { ahi: null, reason: 'coefficients-absent' };
    return { ahi: Math.max(0, Math.expm1(c[0] + c[1] * Math.log1p(odi3uRate))), reason: null };
  }

  /* The Lapat members of `ahiEst`, in one place for the night path and the summary import. */
  function attachLapatA2a(ahiEst, odi3uRate, measuredHr) {
    var lapat = computeLapatA2a(odi3uRate);
    ahiEst.odi3uRate = odi3uRate == null ? null : odi3uRate;
    ahiEst.ahiLapatA2a = lapat.ahi;
    ahiEst.ahiLapatMeasuredHr = measuredHr == null ? null : measuredHr;
    if (lapat.reason) ahiEst.ahiLapatA2aReason = lapat.reason;
    return ahiEst;
  }

  // ═══════════════════════════════════════════════════════════════
  // v20.3: TIER 1 — Night Extras (12 simple metrics)
  // ═══════════════════════════════════════════════════════════════
  function computeNightExtras(rows, stats, desat, odi1, odi4, hb) {
    var n = rows.length;
    if (n < 60 || !stats) return null;
    var spo2 = rows.map(function (r) {
      return r.spo2;
    });
    var hr = rows.map(function (r) {
      return r.hr;
    });
    var TWO_HR = Math.min(n, 7200); // 2h in samples at 1Hz

    /* §∅ — group G2 of the null-and-zero audit (board #6444, findings N1-10, N1-42 and N2-3).
       Seven members below read a confident 0 over a stream the device never measured, so a fully
       unmeasured night was indistinguishable from a measured-clean one. Three separate mechanisms:
       • `stats.minSpo2` / `maxHr` are already null (residue 2026-09-13-oxydex-stats-block-absence-
         to-number), and `null - null` is 0, so both RANGES published a 0 spread.
       • each split-night reducer coerced every null to 0 and divided by the WHOLE slice, so an
         absent half dragged the mean to 0 and a fully absent half read exactly 0.
       • `tirCount / n` scored the measured samples against EVERY row, so a night in range over
         100 % of its measured time read 50 % when half the night was never recorded.
       Each member now reads its own MEASURED subset and is null when that subset is empty. The
       time-in-range denominator follows `stats.t95pct` and `t90pct`, which already take the measured
       set as both numerator and denominator a few hundred lines below. */
    function _finOf(a) {
      var out = [];
      for (var fi = 0; fi < a.length; fi++) if (typeof a[fi] === 'number' && isFinite(a[fi])) out.push(a[fi]);
      return out;
    }
    function _meanFin(a, dp) {
      var f = _finOf(a);
      if (!f.length) return null;
      var sum = 0;
      for (var mi = 0; mi < f.length; mi++) sum += f[mi];
      return +(sum / f.length).toFixed(dp);
    }

    // SpO2 range
    var spo2Range = stats.maxSpo2 != null && stats.minSpo2 != null ? +(stats.maxSpo2 - stats.minSpo2).toFixed(1) : null;

    // Time-in-range 94–99%, over the MEASURED seconds
    var spo2Meas = _finOf(spo2);
    var tirCount = spo2Meas.filter(function (v) {
      return v >= 94 && v <= 99;
    }).length; // TIR94-99: excludes ceiling-artifact 100%
    var tir9499 = spo2Meas.length ? +((tirCount / spo2Meas.length) * 100).toFixed(1) : null;

    // Split-night SpO2
    var earlyS = spo2.slice(0, TWO_HR);
    var lateS = spo2.slice(Math.max(0, n - TWO_HR));
    var meanSpo2Early = _meanFin(earlyS, 2);
    var meanSpo2Late = _meanFin(lateS, 2);

    // HR range + split-night HR
    var hrRange = stats.maxHr != null && stats.minHr != null ? +(stats.maxHr - stats.minHr).toFixed(0) : null;
    var earlyH = hr.slice(0, TWO_HR);
    var lateH = hr.slice(Math.max(0, n - TWO_HR));
    var meanHrEarly = _meanFin(earlyH, 1);
    var meanHrLate = _meanFin(lateH, 1);

    // Motion bursts (runs of motion>0 lasting ≥3s)
    var motionBursts = 0;
    var inBurst = false,
      burstLen = 0;
    for (var i = 0; i < n; i++) {
      if (rows[i].motion > 0) {
        inBurst = true;
        burstLen++;
      } else {
        if (inBurst && burstLen >= 3) motionBursts++;
        inBurst = false;
        burstLen = 0;
      }
    }
    if (inBurst && burstLen >= 3) motionBursts++;

    // Longest clean SpO2 run (>95%, in minutes)
    /* §∅ — A CLEAN RUN IS A STRETCH OF MEASURED TIME, AND ZERO MINUTES IS A READING. `null > 95` is
       false, so a night whose SpO2 channel never reported walked this loop to `longestCleanRun = 0`,
       and `computeVagalIndex` (removed 2026-12-25, #25122 card 7) divided that into its logarithmic
       term and published `vagalIndex: 0` labelled "Low" — a stated vagal verdict over a signal nobody
       measured. That guard already tested `extras.longestCleanRun == null`, which it could never see. A night that
       DID measure SpO2 and stayed in range keeps a real 0. */
    var longestCleanRun = 0,
      curRun = 0;
    for (var i = 0; i < n; i++) {
      if (spo2[i] > 95) {
        curRun++;
        if (curRun > longestCleanRun) longestCleanRun = curRun;
      } else curRun = 0;
    }
    longestCleanRun = /** @type {any} */ (spo2Meas.length ? +(longestCleanRun / 60).toFixed(1) : null);

    // Nadir density — a rate over recording time, and a channel that never reported has no rate.
    // A MEASURED night with no desaturation still reads 0.00/hr, which is a real count over real time.
    var nadirCount = desat && desat.nadir ? desat.nadir.count : 0;
    var durationHr = _oxyLookedSec(rows).sec / 3600;
    var nadirDensity = desat && desat.nadir && durationHr > 0 ? +(nadirCount / durationHr).toFixed(2) : null;

    // T95 burden score: T95% × sqrt(T-AUC weighted)
    var t95BurdenScore = null;
    /* §∅ N1-42 — `stats.t95pct` is null on a night with no measured SpO2, and `null * 0` is 0, so
       the score published a 0 burden for a night nothing was read on. A measured burden of 0 is a
       real reading and still survives this guard. */
    if (stats && hb && stats.t95pct != null) {
      var tAUC = hb.total || 0;
      t95BurdenScore = +(stats.t95pct * Math.sqrt(Math.max(0, tAUC))).toFixed(2);
    }

    // ODI-4/ODI-1 ratio (depth distribution index)
    var odi41ratio = null;
    // ∅ `null / rate` is 0, so a refused ODI-4 published a depth-distribution index of 0.000.
    if (odi4 && _has(odi4.rate) && odi1 && odi1.odi1Rate > 0) {
      odi41ratio = +(odi4.rate / odi1.odi1Rate).toFixed(3);
    }

    return {
      spo2Range: spo2Range,
      tir9499: tir9499,
      meanSpo2Early: meanSpo2Early,
      meanSpo2Late: meanSpo2Late,
      hrRange: hrRange,
      meanHrEarly: meanHrEarly,
      meanHrLate: meanHrLate,
      motionBursts: motionBursts,
      longestCleanRun: longestCleanRun,
      nadirDensity: nadirDensity,
      t95BurdenScore: t95BurdenScore,
      odi41ratio: odi41ratio
    };
  }

  // ═══════════════════════════════════════════════════════════════
  // v20.3: TIER 2 — Rolling Window Metrics (8 metrics)
  // ═══════════════════════════════════════════════════════════════
  function computeRollingMetrics(rows, desat, comp, blArr, odiDrop) {
    var n = rows.length;
    if (n < 600) return null;
    var spo2 = rows.map(function (r) {
      return r.spo2;
    });
    var hr = rows.map(function (r) {
      return r.hr;
    });
    var W10 = 600; // 10-min
    var W30 = 1800; // 30-min
    var W5 = 300; // 5-min
    var durationHr = n / 3600;

    /* §∅ N1-08 — THE WORST WINDOW WAS THE EMPTIEST WINDOW (residue
       2026-11-15-oxydex-rolling-metrics-read-null-windows-as-worst). Three statistics in this
       function read absence as a measurement, and this is the first: `reduce((a, b) => a + b, 0)`
       coerces every absent second to a saturation of 0, so a 10-minute window the sensor spent off
       read as a mean near zero and won `worst10` outright — the worst SpO2 on record, out of a
       window with no record. Each window's mean is over the samples that EXIST, through the house
       helper, and a window must carry the support this file already requires of a published statistic
       over this column (60 samples: `computeSpO2Shape`'s `m < 60`, the 5-minute binner's
       `hrCovered >= 60`). `worst10` is null when no window reached that floor, never the old 0,
       which read as a saturation of zero — the worst value the scale holds. */
    var ROLL_MIN_MEASURED = 60;
    // Worst 10-min SpO2 window
    var worst10 = null;
    for (var i = 0; i + W10 <= n; i += 60) {
      var _w10 = _avgPresent(spo2.slice(i, i + W10));
      if (!_w10 || _w10.n < ROLL_MIN_MEASURED) continue;
      if (worst10 == null || _w10.mean < worst10) worst10 = _w10.mean;
    }
    worst10 = worst10 != null && isFinite(worst10) ? +worst10.toFixed(2) : null;

    // Worst 30-min T95 window
    // ∅ null until a 30-min window is evaluated: at 10–30 min of data the loop never runs, and the old 0 published
    // "no window had any time below 95 %" for a night no window examined
    var worstT95 = null;
    for (var i = 0; i + W30 <= n; i += 60) {
      var seg = spo2.slice(i, i + W30);
      /* §∅ `null < 95` is TRUE and the denominator was the window LENGTH, so each absent second
         counted as a second below 95 % over a count that never dropped: a 30-minute hole published
         T95 = 100 %, the worst window of the night, manufactured. Both sides read the measured
         samples now — the share this file states beside `nSpo2` ("every rate below divides by the
         measured count") — under the same support floor as `worst10`. */
      var _t95N = 0,
        _t95Below = 0;
      for (var _ti = 0; _ti < seg.length; _ti++) {
        if (!_has(seg[_ti])) continue;
        _t95N++;
        if (seg[_ti] < 95) _t95Below++;
      }
      if (_t95N < ROLL_MIN_MEASURED) continue;
      var pct = (_t95Below / _t95N) * 100;
      if (worstT95 == null || pct > worstT95) worstT95 = pct;
    }
    worstT95 = worstT95 != null && isFinite(worstT95) ? +worstT95.toFixed(1) : null;

    /* §∅ A WINDOW OF HOLES IS NOT A STABLE WINDOW. With every sample absent the present-blind mean
       is 0 and each `(null - 0)` term is 0, so the SD came out at exactly 0 and the window scored as
       the calmest kind there is. The SD is over the present samples on the present mean, through the
       house helper, and a window below the support floor is not scored at all. `_stableScored`
       carries the population: with no scorable window the count is null, because "no window was
       stable" and "no window was examined" are different facts and 0 states the first. */
    // SpO2 stable windows (5-min with SD < 1%)
    var stableWins = 0,
      _stableScored = 0;
    for (var i = 0; i + W5 <= n; i += W5) {
      var _s5 = spo2.slice(i, i + W5);
      var _s5m = _avgPresent(_s5);
      if (!_s5m || _s5m.n < ROLL_MIN_MEASURED) continue;
      _stableScored++;
      // the SD is non-null here because `_avgPresent` above already found present samples.
      if (/** @type {number} */ (_sdPresent(_s5)) < 1) stableWins++;
    }

    // CDI: Cyclic Desaturation Index — SpO2 oscillations crossing mean±2SD per hour
    /* §∅ API-sweep triage row oxydex-cdi-mean-over-nulls — the mean and SD reduced over the raw column,
       so each absent second added 0 to the sum and a full `(0 - mean)^2` to the spread, which moved
       both thresholds. They are over the MEASURED samples now, through the house helpers, under the
       same support floor as the windows above; below it the CDI refuses (null), never a 0. The
       threshold fallbacks below are never read: the crossing loop does not run when `_cdiOK` is false. */
    var _cdiM = _avgPresent(spo2);
    var _cdiOK = !!_cdiM && _cdiM.n >= ROLL_MIN_MEASURED;
    var globalMean = _cdiM && _cdiOK ? _cdiM.mean : 0;
    var globalSD = _cdiOK ? /** @type {number} */ (_sdPresent(spo2)) : 0;
    var hiThresh = globalMean + 2 * globalSD,
      loThresh = globalMean - 2 * globalSD;
    var cdiCross = 0,
      cdiState = 0;
    for (var i = 0; _cdiOK && i < n; i++) {
      /* §∅ · an absent sample is not an excursion. `loThresh` is globalMean − 2·SD, always POSITIVE
         for SpO₂, so `null < loThresh` is ALWAYS TRUE: every null forced the state to −1 and each
         entry bumped `cdiCross`, the CDI's own count — a dropout manufactured cyclical
         desaturation out of nothing measured (measured: cdi 1 on a flat-healthy night with a gap). */
      if (spo2[i] == null) continue;
      var newState = spo2[i] > hiThresh ? 1 : spo2[i] < loThresh ? -1 : cdiState;
      if (newState !== cdiState && newState !== 0) {
        cdiCross++;
        cdiState = newState;
      }
    }
    var cdi = !_cdiOK ? null : durationHr > 0 ? +(cdiCross / durationHr / 2).toFixed(2) : 0; // /2 = full cycles

    // Post-dip HR response: mean HR change 60s after each nadir
    var postDipDeltas = [];
    // §2: dropped the vestigial `desat.nadir.count > 0` pre-gate — a coarse "any events?" check from
    // the pre-unification separate loop. postDipDeltas.length below is the real gate, and it scores the
    // SET THIS USES (ODI-4 entry + anti-chatter HYSTERESIS close — §3 satellite set), not the simple-
    // close self-gated nadir.count. §1: shared p90-ceiling blArr threaded. DEX-EVENT-UNIFY-FOLLOWUPS-II.
    detectDesatEvents(spo2, { dropPct: _odiDropOf(odiDrop), blArr: blArr }).forEach(function (e) {
      var postIdx = Math.min(n - 1, e.nadirIdx + 60);
      /* §∅ N2-3 — the SpO2 channel alone detects these events, so a pulseless night still reached
         this line, where `null - null` pushed a 0 bpm arousal per event and the mean read 0. A pair
         needs BOTH its HR samples measured; an event that lacks either is no arousal measurement. */
      var _hrPost = hr[postIdx];
      var _hrNadir = hr[e.nadirIdx];
      if (postIdx < n && e.nadirIdx < n && typeof _hrPost === 'number' && isFinite(_hrPost) && typeof _hrNadir === 'number' && isFinite(_hrNadir)) postDipDeltas.push(_hrPost - _hrNadir);
    });
    var postDipHrResponse = postDipDeltas.length
      ? +(
          postDipDeltas.reduce(function (a, b) {
            return a + b;
          }, 0) / postDipDeltas.length
        ).toFixed(1)
      : null;

    // HR deceleration runs: ≥3 BPM total decrease sustained ≥30s
    /* §∅ A RUN ACROSS A HOLE IS NOT A RUN. `null < hr[i - 1]` is TRUE, so every absent second
       EXTENDED a deceleration run with no sample behind it, and `decelStartHR - hr[i - 1]` then read
       the hole as a fall to 0 bpm, which closes any run as a qualifying 3 bpm descent. A hole CLOSES
       the run — the owner's 2026-09-17 ruling, a discontinuity refuses — because skipping the pair
       would join the runs either side of a dropout into one sustained descent nobody recorded.
       `_decelLastHR` is the last MEASURED sample of the run, so the closing test reads a real value
       rather than the hole that ended it. */
    var hrDecelRuns = 0,
      decelLen = 0,
      decelStartHR = 0,
      _decelLastHR = null;
    for (var i = 1; i < n; i++) {
      if (!_has(hr[i]) || !_has(hr[i - 1])) {
        if (decelLen >= 30 && _has(_decelLastHR) && decelStartHR - _decelLastHR >= 3) hrDecelRuns++;
        decelLen = 0;
        decelStartHR = 0;
        _decelLastHR = null;
        continue;
      }
      if (hr[i] < hr[i - 1]) {
        if (decelLen === 0) decelStartHR = hr[i - 1]; // capture baseline before first step
        decelLen++;
        _decelLastHR = hr[i];
      } else {
        if (decelLen >= 30 && decelStartHR - hr[i - 1] >= 3) hrDecelRuns++;
        decelLen = 0;
        decelStartHR = 0;
        _decelLastHR = null;
      }
    }
    if (decelLen >= 30 && decelStartHR - hr[n - 1] >= 3) hrDecelRuns++; // end-of-array run
    /* ∅ Shrike 1709 A1 — a pulse column with no measured sample has no runs to count. The loop
       above read 0 there, and the CSV printed it as a measured zero. */
    var _hrSeen = 0;
    for (var _hi = 0; _hi < n; _hi++) if (_has(hr[_hi])) _hrSeen++;

    // Intra-night NSI: NSI per 90-min epoch (early/mid/late)
    var EPOCH = 5400; // 90 min
    /* ∅ The floor an HR aggregate needs in this file already, cited and not fitted: the 5-minute
       binner at the bottom of this module publishes `hr: null` unless `hrCovered >= 60`. An SD needs
       at least the support a mean does, so the same absolute count gates this leg. Measured on the
       real night `...20260503210952`: an epoch left with 8 measured samples of 5400 (0.15 %) returned
       SD 0.43 and published a mini-NSI of 2, against 5 for the same epoch fully measured. Thin HR
       support does not add noise here, it shrinks the SD, so it biases the index toward CALM — the
       same direction as the absence defect this change is about. 60 of 5400 is 1.1 %, so no epoch a
       real recording produces is touched. */
    var NSI_MIN_HR_SAMPLES = 60;
    /* ∅ The same count and the same citation for the other two legs, under its own name so a
       later change to one leg's support does not silently move another's. A share needs at least
       the support a mean does. */
    var NSI_MIN_EPOCH_SAMPLES = 60;
    var intraNightNSI = [];
    for (var e = 0; e < 3; e++) {
      var start = e * EPOCH,
        end = Math.min(n, start + EPOCH);
      if (end <= start) break;
      var seg = rows.slice(start, end);
      var segSpo2 = seg.map(function (r) {
        return r.spo2;
      });
      /* ∅ THE MEASURED HEART RATES, not the rows. `reduce((a, b) => a + b)` coerces every null to
         0, which pulls `segHrMean` toward zero and INFLATES `segHrSD` against a mean no sample sits
         near. The whole-column case is suppressed where `_hrAbsent` is read, but the common case is
         scattered dropout, and it was distorting the published index without reaching that branch.
         Measured on the real night `...20260503210952` at n=26998, nulling 1 HR sample in 11
         (2466 of 26998, 9.1 %): `[41, 5, 9]` became `[60, 26, 29]` — absence read as INSTABILITY.
         The statistic now follows the convention this file states for SpO2: over the samples that
         EXIST, with the MEASURED count as the denominator. A fully measured epoch is unchanged.
         The other two legs of this same average carried the same defect, and #4725 logged them
         rather than repairing them. They are repaired below, on this same convention and floor. */
      var segHr = seg.map(function (r) {
        return r.hr;
      });
      /* `_avgPresent` / `_sdPresent` are the helpers #4689 added for exactly this, so the statistic
         is single-sourced with every other HR consumer in this file. `_avgPresent` returns null when
         the epoch measured nothing, and its `n` is the measured count the floor above reads. */
      var _segHrStat = _avgPresent(segHr);
      var _segHrSd = _segHrStat && _segHrStat.n >= NSI_MIN_HR_SAMPLES ? _sdPresent(segHr) : null;
      /* ∅ THE MEASURED SAMPLES, not the rows — this file's own convention, stated beside
         `nSpo2`: "every rate below divides by the measured count". `null < 95` is TRUE and
         `null > 0` is FALSE, so each absent SpO2 sample counted as a second below 95 and each
         absent motion sample counted as a still second, both over the unchanged row count. Absence
         pushed the T95 leg UP and the motion leg DOWN, and the index moved with no sample behind the
         move. The whole-column cases were already suppressed, at `_motionUnusable` for motion and
         `_hrAbsent` for HR; scattered dropout inside a night that measures elsewhere never reaches
         either branch, and that is the common shape.
         Measured on the real night `...20260503210952` at n=26998. Nulling SpO2 over rows 4000 to
         12000 took `[41, 5, 9]` to `[42, 37, 33]`; the same window of motion, varying rather than
         absent, reads `[64, 38, 28]`, so the motion leg carries up to 33 points of this index. Rows
         `2026-11-09-mini-nsi-counts-absent-spo2-as-a-desaturated-second` and
         `2026-11-09-the-nsi-motion-null-guard-tests-the-whole-column-only` hold both measurements.
         A fully measured epoch is unchanged: with no absent sample the measured count equals the row
         count, and both rates are what they were. */
      var _segSpo2Measured = segSpo2.filter(_has);
      var _segMotMeasuredN = 0,
        _segMotMovingN = 0;
      for (var _mi = 0; _mi < seg.length; _mi++) {
        if (!_has(seg[_mi].motion)) continue;
        _segMotMeasuredN++;
        if (seg[_mi].motion > 0) _segMotMovingN++;
      }
      // Mini-NSI: T95 + HR variance + motion
      var segT95 =
        _segSpo2Measured.length >= NSI_MIN_EPOCH_SAMPLES
          ? (_segSpo2Measured.filter(function (v) {
              return v < 95;
            }).length /
              _segSpo2Measured.length) *
            100
          : null;
      var segMot = _segMotMeasuredN >= NSI_MIN_EPOCH_SAMPLES ? (_segMotMovingN / _segMotMeasuredN) * 100 : null;
      /* ∅ `?? 0` WOULD BE THE BUG AGAIN. An epoch that measured no heart rate at all has no HR
         leg, and a 0 there is the best stability the scale can express — which is how this metric
         came to read an absent pulse as a calm one. `_hrAbsent` only catches a night whose WHOLE
         column is empty; an epoch-sized hole inside a night that has HR elsewhere never reaches it.
         So the epoch refuses on its own, and the two measured epochs beside it still report. The
         array therefore carries a null per unmeasured epoch, and `oxydex-app.js` already renders
         the whole-array null; a per-epoch null joins as an empty cell, which a reader can tell from
         a number.
         THE FLOOR IS A COUNT HERE AND A SHARE IN `computeSleepStageProxy`, deliberately. That
         function classifies one 120-sample window at a time against `segSD < 3`, so what matters is
         how much of THAT window it read — a share. This leg reduces a 90-minute epoch to one number,
         where the question is whether the SD has support at all — a count, and the count the
         5-minute binner already states. Both refuse rather than annotate, because an epoch and a
         window are COMPONENTS of their output, not samples of it.
         ALL THREE LEGS NOW REFUSE ON THEIR OWN FLOOR, so this average never mixes a measured leg
         with an absent one. The owner's 2026-10-11 framing, recorded where `_motionUnusable` nulls
         this array, rules out a renormalisation over the legs that remain: an index of two legs
         sharing a name with an index of three changes identity between nights. */
      var miniNSI =
        _segHrSd == null || segT95 == null || segMot == null ? null : Math.min(100, Math.round(((Math.min(1, segT95 / 30) + Math.min(1, _segHrSd / 20) + Math.min(1, segMot / 30)) / 3) * 100));
      intraNightNSI.push(miniNSI);
    }

    return {
      worst10minSpo2: worst10,
      worst30minT95: worstT95,
      spo2StableWindows: _stableScored > 0 ? stableWins : null,
      cdi: cdi,
      postDipHrResponse: postDipHrResponse,
      hrDecelRuns: _hrSeen ? hrDecelRuns : null,
      intraNightNSI: intraNightNSI
    };
  }

  // ═══════════════════════════════════════════════════════════════
  // v20.3: TIER 3 — Pattern Probability Scores
  // ═══════════════════════════════════════════════════════════════
  function computePatternScores(pbMet, osc, cross, flags, odi4) {
    // NOTE: cs is a CONSTRUCTED, NON-VALIDATED composite score (0-3) meant as a
    // directional flag for discussion, not diagnoses. See the on-page disclaimer.
    //
    // Cheyne-Stokes probability (0-3)
    // CS criterion: PB cycle within the clinical CSR range (~40-130 s; classic
    // 45-90 s, up to ~120 s in severe heart failure), plus BLUNTED_AROUSAL,
    // low cardiorespiratory coupling, and low ODI-4 despite high PB burden.
    var cs = 0;
    if (pbMet && pbMet.pbCycleLen !== null) {
      if (pbMet.pbCycleLen >= 40 && pbMet.pbCycleLen <= 130) cs++; // clinical CSR cycle window
    }
    if (
      flags &&
      flags.some(function (f) {
        return f.code.indexOf('BLUNTED_AROUSAL') >= 0;
      })
    )
      cs++;
    if (cross && cross.crcIdx != null && cross.crcIdx < 0.2) cs++;
    // CS-specific: low ODI despite high PB burden (central = less desaturation per event)
    // ∅ `null < 3` is TRUE, so a refused ODI-4 scored the "low ODI despite high PB burden" point.
    if (odi4 && _has(odi4.rate) && odi4.rate < 3 && osc && osc.episodeCount >= 5) cs++;
    cs = Math.min(3, cs);
    /* ∅ (row 2026-12-25-oxydex-gives-no-sign-for-an-unread-indicator-or-axis) — "no indicator was met" and
       "no indicator could be read" both gave 0. An indicator is READ when its inputs decide the answer:
       one measured input that rules it out is sufficient. With none read the score is null. */
    var ep = osc && _has(osc.episodeCount) ? osc.episodeCount : null;
    var odiRate = odi4 && _has(odi4.rate) ? odi4.rate : null;
    var arousalMet = !!(
      flags &&
      flags.some(function (f) {
        return f.code.indexOf('BLUNTED_AROUSAL') >= 0;
      })
    );
    var csRead = [
      !!(pbMet && pbMet.pbCycleLen != null) || (ep != null && ep < 1),
      arousalMet || (ep != null && (ep < 6 || !!(cross && cross.divergePct != null))),
      !!(cross && cross.crcIdx != null),
      (odiRate != null && (odiRate >= 3 || ep != null)) || (ep != null && ep < 5)
    ].filter(Boolean).length;

    /* THE LIKELIHOOD LADDER IS WITHDRAWN (OXYDEX-PB-OVERCALL-FOLLOWUPS §2).
       The CS ladder read `['Unlikely', 'Possible', 'Probable', 'Likely']` and were indexed by a 0-3
       INDICATOR COUNT. That is a likelihood word attached to a number that cannot carry one, and for
       CS the parent brief measured exactly why: `detectOscillations` has NO periodicity test — no
       cycle-length criterion, no crescendo-decrescendo — and counts crossings of an ABSOLUTE 95 %
       level, so on a corpus whose overnight mean is 94.6-96.6 % it tracks mild hypoxemia burden
       (r = 0.893 with time below 95 %) rather than the respiratory rhythm "Cheyne-Stokes" names.
       Night-level agreement with the CPAP's own PB scoring was kappa = -0.039, worse than chance.

       The score, its 0-3 ladder and every gate on it are UNCHANGED — this is a wording fix, not a
       retune, and §5.2 found no defensible threshold on this corpus so retuning would be guessing.
       What changes is that the surface now states the count it actually has. Same shape as the
       context line at the one-line impression, which the parent already tempered. */
    var csLabels = ['0/3 indicators', '1/3 indicators', '2/3 indicators', '3/3 indicators'];
    // The UARS count beside it left on 2026-12-25 (#25122 card 8): no source gives its criteria.
    // The label states the count of read indicators only when it is short of the four.
    return {
      csScore: csRead ? cs : null,
      csLabel: csRead ? csLabels[cs] + (csRead < 4 ? ' (' + csRead + ' of 4 read)' : '') : 'no indicator could be read',
      csRead: csRead
    };
  }

  // ═══════════════════════════════════════════════════════════════
  // v20.4: TIER 3 continued — Signal Processing Metrics
  // ═══════════════════════════════════════════════════════════════

  // DFA α1 — Detrended Fluctuation Analysis (short-scale exponent)
  // OSA signature: α1 ≈ 0.5 (random-walk-like). Normal: α1 ≈ 0.8–1.1.
  // Uses log-log regression of RMS fluctuation vs window size (n=4..64).
  function computeDFA(rows) {
    var spo2 = (rows || [])
      .map(function (r) {
        return r && r.spo2 != null ? r.spo2 : null;
      })
      .filter(function (v) {
        return v != null && isFinite(v);
      });
    var n = spo2.length;
    if (n < 256) return null;
    // DEEP-AUDIT-2026-07-11 §9: the old `spo2.slice(0, 3600)` analysed only the FIRST HOUR of a 6–10 h
    // night and disclosed nothing — the surfaced DFA α1 chip described the settle-in window, not the
    // night. The cap was never performance-motivated (DFA is O(N·scales)), so it is simply gone: α1 now
    // spans the whole recording. Same defect the sibling computeHREntropy below already fixed — it was
    // applied to one of three siblings and these two were missed.
    var mean =
      spo2.reduce(function (a, b) {
        return a + b;
      }, 0) / n;
    var y = [];
    var cum = 0;
    for (var i = 0; i < n; i++) {
      cum += spo2[i] - mean;
      y.push(cum);
    }
    var scales = [4, 8, 16, 32, 64];
    var logN = [],
      logF = [];
    for (var s = 0; s < scales.length; s++) {
      var wn = scales[s];
      var rmsSum = 0,
        count = 0;
      for (var start = 0; start + wn <= n; start += wn) {
        var seg = y.slice(start, start + wn);
        var xm = (wn - 1) / 2;
        var ym =
          seg.reduce(function (a, b) {
            return a + b;
          }, 0) / wn;
        var num = 0,
          den = 0;
        for (var k = 0; k < wn; k++) {
          num += (k - xm) * (seg[k] - ym);
          den += (k - xm) * (k - xm);
        }
        var slope = den ? num / den : 0,
          intercept = ym - slope * xm;
        var resVar = 0;
        for (var k = 0; k < wn; k++) {
          var r = seg[k] - (slope * k + intercept);
          resVar += r * r;
        }
        rmsSum += Math.sqrt(resVar / wn);
        count++;
      }
      if (count > 0) {
        logN.push(Math.log(wn));
        logF.push(Math.log(Math.max(1e-12, rmsSum / count)));
      }
    }
    if (
      logN.length < 2 ||
      logF.some(function (v) {
        return !isFinite(v);
      })
    )
      return { alpha1: null, dfaLabel: '—' };
    var xm2 =
      logN.reduce(function (a, b) {
        return a + b;
      }, 0) / logN.length;
    var ym2 =
      logF.reduce(function (a, b) {
        return a + b;
      }, 0) / logF.length;
    var num2 = 0,
      den2 = 0;
    for (var i = 0; i < logN.length; i++) {
      num2 += (logN[i] - xm2) * (logF[i] - ym2);
      den2 += (logN[i] - xm2) * (logN[i] - xm2);
    }
    var alpha1 = den2 ? +(num2 / den2).toFixed(3) : null;
    var label = alpha1 === null || !isFinite(alpha1) ? '—' : 'SpO₂ DFA (α1=' + alpha1 + ') — HR-DFA thresholds do not apply to SpO₂ signal';
    return { alpha1: alpha1, dfaLabel: label };
  }

  // SpO2 FFT — dominant frequency in 0.01–0.05 Hz band (respiratory oscillation)
  // Fast: probe 20 candidate frequencies only instead of full DFT
  // FFT CYCLE LENGTH — periodic breathing / Cheyne-Stokes period, WITH A NULL.
  //
  // ⚠️ THIS USED TO RETURN A NUMBER ALWAYS. It took a raw-power argmax over 11 unevenly-spaced probe
  // frequencies with no background and no significance test, so it could not say "no cycle detected".
  // Measured on pure AR(1) with nothing planted, it pinned to the 0.005 Hz band edge in 12 % of runs at
  // rho=0, rising to 55 % at rho=0.995: on a featureless night it reported a confident cycle length.
  //
  // ⚠️ AND YET THE CORPUS SAYS THE METRIC IS REAL, which is why this is a significance test and NOT a
  // retraction. Across 103 O2Ring nights (median lag-1 rho 0.9813) only 19/103 = 18 % hit the 200 s edge
  // against a 42 % null — exact one-sided p = 3.3e-7, Wilson CI [0.121, 0.270] excluding 0.42 — and the
  // cycles spread across 62-125 s, the classic periodic-breathing range. The fix must KEEP those and drop
  // the fabricated ones. (OXYDEX-FFT-CYCLE-NULL-2026-08-16-BRIEF.)
  //
  // METHOD — THE RULE IS THEIRS, THE ESTIMATOR IS OURS, and the two must not read as one citation.
  // The height-over-background rule is Mann, M. E. & Lees, J. M. (1996), Climatic Change 33, 409-445,
  // doi 10.1007/BF00142586: test peak HEIGHT against a fitted red background, never peak LOCATION. In a
  // red spectrum the argmax sits near the low-frequency end by construction, so its position carries no
  // information. Those authors fit the persistence to a median-smoothed multitaper spectrum. Step 1
  // below fits it from two autocovariances instead, which is cheaper and is a DIFFERENT method, so the
  // number carries no authority from that paper (row
  // 2026-11-25-fft-null-rho-falls-under-whole-percent-spo2).
  //
  //   1. rho = the AR(1) persistence of the mean-removed series (the background's only parameter),
  //      read as the autocovariance at LAG 2 OVER the autocovariance at LAG 1.
  //      ⚠️ NOT the lag-1 autocorrelation, and on a quantised signal that choice decides the null.
  //      A whole-percent SpO2 sample is a smoother value plus a rounding error, and that error is
  //      WHITE: it adds variance at lag 0 and nothing at any other lag. So `r1/r0` falls, the fitted
  //      background flattens, the low-frequency end stops being modelled as red, and the argmax there
  //      clears the threshold on a featureless record. An AR(1) autocovariance decays as rho^k, so
  //      `r2/r1` is the same rho and the rounding error reaches neither term.
  //      MEASURED on this function, 48 synthetic nights of 27,600 samples at 1 Hz per row, nothing
  //      planted, so every detection is a fabrication — and the planted row is the control that stops
  //      the repair from being "refuse more":
  //                                        r1/r0    r2/r1    median r1/r0   median r2/r1
  //        AR(1) 0.98  SD 1.2 continuous    0/48     0/48        0.9798         0.9798
  //        AR(1) 0.98  SD 1.2 rounded       3/48     0/48        0.9367         0.9720
  //        AR(1) 0.98  SD 0.6 rounded      25/48     0/48        0.8918         0.9504
  //        AR(1) 0.98 SD 1 + 0.80 SD 0.3    9/48     0/48        0.9066         0.9602
  //        AR(1) 0.995 SD 1.2 rounded       0/48     0/48        0.9679         0.9866
  //        a planted 80 s cycle, amp 0.3   48/48    48/48  (every one within 10 s of 80 s)
  //      `r2/r1` recovers the persistence toward 0.98 without reaching it, because a quantisation
  //      error is not perfectly white against the signal that produced it. It recovers enough: no
  //      fabrication survives at any row above.
  //   2. AR(1) spectrum  S(f) ~ (1-rho^2) / (1 - 2 rho cos(2 pi f / fs) + rho^2), evaluated on the probe
  //      grid and scaled by the MEDIAN observed/theoretical ratio — median so a real peak cannot inflate
  //      the background that is supposed to expose it.
  //   3. A periodogram ordinate over its background is ~exponential (chi-square, 2 dof), so
  //      P(ratio > x) = exp(-x). With 11 probes the Sidak-corrected 95 % threshold is
  //      -ln(1 - 0.95^(1/11)) ~= 5.37.
  //
  // This ALSO fixes the uneven-grid bias the brief flagged: dividing by a frequency-dependent background
  // is the normalisation. Comparing raw power across unevenly spaced probes favoured the low end no
  // matter what the signal did.
  // ⚠️ NO FIXED PROBE GRID — the record's OWN Fourier bins.
  // Two grids were tried and both failed for the same reason. The original 11 hand-picked probes left
  // blind spots: a cycle planted at 80 s, between the 100 s and 77 s teeth, measured SNR p05 1.6 against
  // p05 37.0 for the same amplitude at 100 s — invisible. Log-spacing 33 probes did not fix it, it just
  // moved the teeth: 0.01 Hz stopped being a probe and the on-grid case collapsed to p05 3.2.
  //
  // The cause is resolution, not density. An N-sample record resolves fs/N; anything evaluated BETWEEN
  // its Fourier bins loses power to scalloping no matter how many spot frequencies you pick. So evaluate
  // ON the bins — k/N for every k in the band — which is also the basis in which periodogram statistics
  // are actually defined. EVERY bin in the band is evaluated. The transform below costs O(n log n) for
  // the whole band, so the stride that used to cap the work at 400 bins is gone and `bins` (tested)
  // equals `bandBinsN` (held) on every night. The two counts stay published as a TRIPWIRE: a reader who
  // ever sees `bins < bandBinsN` is told the band was sampled and not covered.
  var _FFT_LO_HZ = 0.005; // 200 s
  var _FFT_HI_HZ = 0.05; // 20 s
  // ⚠️ THE THEORETICAL THRESHOLD IS ANTI-CONSERVATIVE AND THE GAP IS MEASURED, NOT GUESSED.
  // Sidak assumes a KNOWN background; ours is fitted from the same series, so the null tail is much
  // heavier than exp(-x) predicts. Measured over 80 pure-AR(1) runs at rho=0.98 (nothing planted):
  //     null   p50 6.1   p95 10.3   p99 14.6   max 23.9      theoretical threshold: 6.98
  // i.e. the theoretical value sits at the null MEDIAN and would fire on ~half of featureless nights.
  // The same geometry with a 2 %-amplitude 80 s cycle planted gives p05 23.7 / p50 43.1, so inflating
  // by 2.2x (-> ~15.4) puts the bar above the null p99 and well below the planted p05.
  // This is a correction for BACKGROUND ESTIMATION, stated and reproducible, not a fitted constant:
  // re-run the group's null/planted report if the background model changes.
  var _FFT_EST_BG_INFLATION = 2.2;
  var _FFT_CONF = 0.95;
  /* THE COVERAGE FLOOR, measured the same way as `_FFT_EST_BG_INFLATION` and re-measurable by the same
     report. An absent sample contributes nothing to a bin, so the gaps act as a window and raise a
     floor that the AR(1) background cannot describe. The detector then clears its own threshold on a
     featureless night. Measured 2026-11-09 over 48 AR(1) nights of 1200 samples at rho = 0.98, with a
     planted 80 s cycle for the positive side, absent samples scattered at random:
       absent   0 %  0.25 %   1 %   2 %   3 %     5 %     8.33 %
       false  1/48    1/48  1/48  2/48  2/48    6/48      17/48
       found 48/48   48/48 48/48 48/48 48/48   48/48      48/48
     The planted cycle survives every level, so a floor costs no real detection. The fabrication rate
     holds at the nominal 5 % through 3 % absence and then climbs, so 0.97 is the last honest level.
     Re-run the group `oxydex · fft-null · absence` null and planted legs if the background model moves. */
  var _FFT_MIN_COVERAGE = 0.97;
  // The Sidak threshold is computed PER CALL from the bins actually tested — see computeSpO2FFT.

  /* `present` is OPTIONAL and LAST: a caller with no absent samples passes nothing and reads the same
     number as before. A pair spanning an absent sample is not a lag-1 pair in TIME, so the mask drops
     the pair rather than closing the gap — a compacted series would make two samples adjacent that the
     device recorded minutes apart, and the persistence it reports would belong to no recording. */
  function _lag1(x, mean, present) {
    var num = 0,
      den = 0,
      i;
    for (i = 0; i < x.length; i++) {
      if (present && !present[i]) continue;
      den += (x[i] - mean) * (x[i] - mean);
    }
    for (i = 1; i < x.length; i++) {
      if (present && (!present[i] || !present[i - 1])) continue;
      num += (x[i] - mean) * (x[i - 1] - mean);
    }
    if (!(den > 0)) return 0;
    var r = num / den;
    // A background needs a POSITIVE persistence; a negative or absurd rho is not a red spectrum, and
    // clamping is honest here because the alternative is a background that curves the wrong way.
    return r > 0.999 ? 0.999 : r < 0 ? 0 : r;
  }

  /* The masked autocovariance at one lag, averaged over the pairs that EXIST. A pair spanning an
     absent sample is not a pair in TIME, so the mask drops it, exactly as `_lag1` does. The average
     divides by the pairs actually summed, so two lags with different pair counts stay comparable —
     with scattered absence the lag-2 mask drops more pairs than the lag-1 mask. */
  function _acov(x, mean, present, lag) {
    var s = 0,
      m = 0,
      i;
    for (i = lag; i < x.length; i++) {
      if (present && (!present[i] || !present[i - lag])) continue;
      s += (x[i] - mean) * (x[i - lag] - mean);
      m++;
    }
    return m > 0 ? s / m : null;
  }

  /* THE BACKGROUND'S PERSISTENCE, and NOT the lag-1 autocorrelation — see the METHOD note above for
     the measurement. `r2/r1` is rho for an AR(1) series and white measurement noise reaches neither
     term, while `r1/r0` falls on a quantised signal and flattens the background that is supposed to
     expose the peak. The clamp is `_lag1`'s: a background needs a POSITIVE persistence, and an
     absent or non-positive lag-1 term is not a red spectrum. */
  function _bgRho(x, mean, present) {
    var c1 = _acov(x, mean, present, 1),
      c2 = _acov(x, mean, present, 2);
    if (c1 === null || c2 === null || !(c1 > 0)) return 0;
    var r = c2 / c1;
    return r > 0.999 ? 0.999 : r < 0 ? 0 : r;
  }

  function _median(a) {
    var b = a.slice().sort(function (p, q) {
      return p - q;
    });
    var m = b.length >> 1;
    return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2;
  }

  /* ∅ — AN ABSENT SAMPLE IS NOT A VALUE, AND IT IS NOT `-mean` EITHER.
     `rows` carries `spo2: null` wherever the device recorded nothing, and a real O2Ring night held 70
     absent rows of 27,600 (Muse, row 2026-11-08-the-spo2-spectrum-reads-a-null-sample-as-minus-the-mean).
     The previous arithmetic read `r.spo2` straight into both halves. A null added 0 to the mean, which
     pulled the mean below every sample the device measured, and `spo2[t] - mean` evaluated a null to
     `-mean`, which entered EVERY bin as a large negative sample. Absence became a value inside a
     published spectrum.
     The covered samples keep their ORIGINAL index `t`, so the frequency grid stays `k·RATE/n` over the
     recorded span and no sample moves in time. An absent sample contributes nothing to a bin, instead
     of a deviation nobody measured, and the power divides by the COVERED count, which is the population
     the number describes.
     Scattered dropouts ANNOTATE and a discontinuity refuses (owner ruling 2026-09-17). 70 absent rows
     of 27,600 are scattered, so the night keeps its spectrum and publishes `coveredN` beside `spanN`.
     THE SHAPE OF THE ABSENCE IS NOW PUBLISHED, and the remedy is NOT a run-length refusal. Measured
     2026-11-09 over 24 synthetic nights of 27,600 samples at 1 Hz (AR(1) rho 0.98, a planted cycle on a
     tested bin), one contiguous absent run swept 0 to 800 s, against the same absent count scattered:

       one run 0 to 800 s (0 to 2.90 % absent)   fabrications 0/24 at every length, cycle found 24/24
       the same count scattered (60 to 600 s)    fabrications 0/24 at every length, cycle found 24/24
       the run at the start / middle / end       fabrications 0/24 each,            cycle found 24/24
       a cycle in the first 40 % plus an 800 s hole   snr p50 165.2, against 161.1 with no hole
       the row's own case, a 2400 s hole         REFUSED (8.70 % absent, over the 3 % floor)

     The floor caps TOTAL absence at 3 %, so on a 7.67 h night it already bounds any single run to about
     14 minutes, and a 40 min hole at 98 % coverage needs a 33 h record. So nothing measurable survives
     for a run-length threshold to prevent, and a threshold with no measured harm behind it is a number
     nobody can defend. What DID survive is the REASON: a night cut in two was reported as
     `coverage-below-floor`, which describes dropout dust. Below the floor the reason is now named from
     the shape (see the refusal), and above it `absentRunMaxN` travels beside `coveredN` so a consumer
     can tell one hole from scattered dust itself. */
  // In-place radix-2 complex FFT, length a power of two. Each node keeps its own: this file is inlined
  // into bundles that carry neither `motiondex-dsp.js` nor `ecgdex-dsp.js`.
  function _fftR2(re, im) {
    var n = re.length,
      i,
      j = 0,
      k,
      t,
      len,
      half;
    for (i = 0; i < n - 1; i++) {
      if (i < j) {
        t = re[i];
        re[i] = re[j];
        re[j] = t;
        t = im[i];
        im[i] = im[j];
        im[j] = t;
      }
      k = n >> 1;
      while (k <= j) {
        j -= k;
        k >>= 1;
      }
      j += k;
    }
    for (len = 2; len <= n; len <<= 1) {
      var ang = (-2 * Math.PI) / len,
        wr = Math.cos(ang),
        wi = Math.sin(ang);
      half = len >> 1;
      for (i = 0; i < n; i += len) {
        var cr = 1,
          ci = 0;
        for (k = 0; k < half; k++) {
          var ur = re[i + k],
            ui = im[i + k],
            vr = re[i + k + half] * cr - im[i + k + half] * ci,
            vi = re[i + k + half] * ci + im[i + k + half] * cr;
          re[i + k] = ur + vr;
          im[i + k] = ui + vi;
          re[i + k + half] = ur - vr;
          im[i + k + half] = ui - vi;
          var nr = cr * wr - ci * wi;
          ci = cr * wi + ci * wr;
          cr = nr;
        }
      }
    }
  }

  /* THE BAND'S OWN BINS, EXACTLY, AT O(n log n) — `|X(k)|^2` for k = kLo..kHi of the length-`n` DFT.
     Bluestein's identity (k*t = (k^2 + t^2 - (k - t)^2) / 2) turns the DFT into one convolution, so a
     length that is not a power of two keeps ITS OWN Fourier grid: k/n for every k, which is the grid
     the periodogram statistics above are defined on and the grid the per-bin sum this replaces used.
     A zero-padded radix-2 FFT was REJECTED for this: padding moves the grid to k/L and makes
     neighbouring bins interpolations of one another, which both renames every published frequency and
     breaks the Sidak premise that the bins are independent tests.
     `x` arrives mean-removed and ZERO at every absent sample, which is what makes this identical to
     the sum it replaces — that sum skipped an absent sample, and a skipped term is an added zero.
     The chirp angle is taken modulo 2n (`_sq` below), because t^2 reaches 7.6e8 on one night and
     `Math.cos` of an argument that large has already lost the low bits. */
  function _bandPower(x, n, kLo, kHi) {
    var L = 1;
    while (L < 2 * n) L <<= 1;
    var ar = new Float64Array(L),
      ai = new Float64Array(L),
      br = new Float64Array(L),
      bi = new Float64Array(L),
      cw = new Float64Array(2 * n),
      sw = new Float64Array(2 * n),
      i,
      m;
    for (m = 0; m < 2 * n; m++) {
      var a = (Math.PI * m) / n;
      cw[m] = Math.cos(a);
      sw[m] = Math.sin(a);
    }
    // t^2 mod 2n, computed from t mod 2n so the square never leaves the exact-integer range.
    function _sq(t) {
      var r = t % (2 * n);
      return (r * r) % (2 * n);
    }
    for (i = 0; i < n; i++) {
      m = _sq(i);
      ar[i] = x[i] * cw[m];
      ai[i] = -x[i] * sw[m];
    }
    for (i = 0; i < n; i++) {
      m = _sq(i);
      br[i] = cw[m];
      bi[i] = sw[m];
      // The kernel is symmetric in its index, and the negative lags live at the top of the buffer.
      if (i > 0) {
        br[L - i] = cw[m];
        bi[L - i] = sw[m];
      }
    }
    _fftR2(ar, ai);
    _fftR2(br, bi);
    for (i = 0; i < L; i++) {
      var pr = ar[i] * br[i] - ai[i] * bi[i],
        pm = ar[i] * bi[i] + ai[i] * br[i];
      ar[i] = pr;
      ai[i] = -pm; // conjugate, so the forward transform below inverts
    }
    _fftR2(ar, ai);
    var out = new Float64Array(kHi - kLo + 1);
    for (i = kLo; i <= kHi; i++) {
      m = _sq(i);
      var zr = ar[i] / L,
        zi = -ai[i] / L,
        re = zr * cw[m] + zi * sw[m],
        im = zi * cw[m] - zr * sw[m];
      out[i - kLo] = re * re + im * im;
    }
    return out;
  }

  function computeSpO2FFT(rows, fs) {
    var spo2 = rows.map(function (r) {
      return r.spo2;
    });
    var n = spo2.length;
    /* `typeof` first: `isFinite(null)` is TRUE, because `null` converts to 0, so an `isFinite` test
       alone admits every absent sample as a reading of zero. */
    var present = new Uint8Array(n);
    var covered = 0,
      sum = 0,
      pi;
    /* The SHAPE of the absence, not only its amount: `absentRunMaxN` is the longest CONTIGUOUS absent
       stretch, which is what separates two readings of one night from one reading of two stretches. */
    var absentRunMaxN = 0,
      _run = 0;
    for (pi = 0; pi < n; pi++) {
      if (typeof spo2[pi] === 'number' && isFinite(spo2[pi])) {
        present[pi] = 1;
        covered++;
        sum += spo2[pi];
        _run = 0;
      } else {
        _run++;
        if (_run > absentRunMaxN) absentRunMaxN = _run;
      }
    }
    // The floor reads the COVERED count, never the span: a 27,600-row night that measured 400 samples
    // measured 400, and a span-keyed floor would publish a spectrum of 400 readings over 27,600 bins.
    if (covered < 512) return null;
    /* ∅ A REFUSAL THAT NAMES ITSELF. Below the coverage floor the night keeps its population and its
       span, and the peak reads null beside the reason, because a spectrum of this night would report
       the gaps. The short-night case above returns null, which is the shape every consumer already
       reads for it. */
    if (covered / n < _FFT_MIN_COVERAGE) {
      /* ∅ THE REASON IS NAMED, NEVER BORROWED (owner ruling 2026-09-17; residue
         2026-11-09-the-spo2-spectrum-reads-a-gap-run-as-reduced-coverage). `coverage-below-floor`
         describes dropout dust. A night whose absence is mostly ONE stretch was not dropped out, it
         was cut in two, and a consumer told `coverage-below-floor` about it reads the wrong defect.
         PRE-STATED CRITERION, decided before the measurement below: the dominant shape is the one
         holding the MAJORITY of the absent samples. */
      return {
        peakFreqHz: null,
        peakCycSec: null,
        snr: null,
        threshold: null,
        bins: 0,
        /* ∅ The run refused before it computed the band, so the band's population is NULL and not
           0 — a 0 here would read as a band that holds no bin. */
        bandBinsN: null,
        strided: false,
        rhoLag1: null,
        rhoBg: null,
        coveredN: covered,
        spanN: n,
        absentRunMaxN: absentRunMaxN,
        detected: false,
        reason: absentRunMaxN * 2 >= n - covered ? 'absence-run' : 'coverage-below-floor'
      };
    }
    var RATE = fs > 0 ? fs : 1; // SpO2 rows are 1 Hz; the argument keeps that testable
    var mean = sum / covered;
    var rho = _bgRho(spo2, mean, present);
    /* Published beside the background's own number, never fitted into it: the corpus distribution the
       brief records (median 0.9813 over 103 nights) is a LAG-1 distribution, so dropping the key would
       strand it. */
    var rhoLag1 = _lag1(spo2, mean, present);

    var kLo = Math.max(1, Math.ceil((_FFT_LO_HZ * n) / RATE));
    var kHi = Math.min(Math.floor(n / 2) - 1, Math.floor((_FFT_HI_HZ * n) / RATE));
    if (kHi <= kLo) return null;

    var pows = [],
      bg = [],
      fss = [],
      k,
      t;
    /* The deviation series the transform reads. An absent sample enters as 0, which is NOT absence
       standing in as a number: the per-bin sum this replaces skipped that sample, and a skipped term in
       a sum is an added zero. The absence itself is reported by `coveredN`, `spanN` and
       `absentRunMaxN`, and the power below is divided by `covered`, never by the span. */
    var dev = new Float64Array(n);
    for (t = 0; t < n; t++) dev[t] = present[t] ? spo2[t] - mean : 0;
    var band = _bandPower(dev, n, kLo, kHi);
    for (k = kLo; k <= kHi; k++) {
      var f = (k * RATE) / n;
      pows.push(band[k - kLo] / covered);
      var w = (2 * Math.PI * f) / RATE;
      bg.push((1 - rho * rho) / (1 - 2 * rho * Math.cos(w) + rho * rho));
      fss.push(f);
    }
    // Sidak across the bins ACTUALLY tested — the correction must follow the grid, not a constant.
    // Sidak across the bins ACTUALLY tested — the correction must follow the grid, not a constant.
    var thresh = -Math.log(1 - Math.pow(_FFT_CONF, 1 / pows.length)) * _FFT_EST_BG_INFLATION;

    // Scale the AR(1) SHAPE to the data by the MEDIAN ratio. Median, because a mean would let one real
    // peak raise the background that is supposed to expose it.
    var ratios = [],
      fi;
    for (fi = 0; fi < pows.length; fi++) ratios.push(bg[fi] > 0 ? pows[fi] / bg[fi] : 0);
    var scale = _median(ratios);

    var bestSnr = -1,
      bestFreq = null;
    for (fi = 0; fi < pows.length; fi++) {
      var snr = scale > 0 && bg[fi] > 0 ? pows[fi] / (scale * bg[fi]) : 0;
      if (snr > bestSnr) {
        bestSnr = snr;
        bestFreq = fss[fi];
      }
    }
    var ok = bestFreq != null && bestSnr >= thresh;
    // Computed under the guard rather than in a ternary so the null-narrowing is direct — a ternary on
    // `ok` does not tell the checker that `bestFreq` is non-null inside it.
    var peakF = null,
      peakC = null;
    if (ok && bestFreq != null) {
      peakF = +bestFreq.toFixed(4);
      peakC = +(1 / bestFreq).toFixed(0);
    }
    return {
      // NULL, not 0 and not a spurious number: a missing measurement must be visible as missing
      // (CLAUDE.md §🔒, by analogy). Every consumer must tolerate an absent cycle.
      peakFreqHz: peakF,
      peakCycSec: peakC,
      // Published so the verdict can be audited against the ground it was computed from.
      snr: +bestSnr.toFixed(2),
      threshold: +thresh.toFixed(2),
      bins: pows.length,
      /* ∅ THE BAND'S POPULATION BESIDE THE VERDICT, the same shape as `coveredN` and `spanN` below:
         `bins` is what the run TESTED and `bandBinsN` is what the band HOLDS. They are EQUAL on every
         night, because the transform above evaluates every bin the band holds. The pair stays published
         as a TRIPWIRE: it is the only field by which a consumer can separate a sampled band from a
         covered one, so a cap reintroduced later cannot reduce coverage silently.
         Row 2026-11-09-the-spo2-spectrum-strides-past-an-adjacent-bin is what the stride cost: a cycle
         on a skipped bin published the same two fields as a quiet night, and no reader could separate
         the two. Measured 2026-11-09 over three vm realms — the shipped
         400-bin stride, the same code with the cap raised to 100,000, and this transform — each over
         nights of 27,600 samples at 1 Hz, where the band holds 1,243 bins. Every published field
         (`detected`, `peakFreqHz`, `bins`, `snr`, `threshold`) agrees between this transform and the
         direct sum at its published precision on all 6 exactness nights. On one night, median of three
         runs, this function costs 64 ms here against 10,059 ms strided and 27,459 ms for the direct
         sum over the full band. Over 48 nights carrying a 2-unit cycle drawn uniformly in the band,
         this transform detects 48 and the stride detects 40; the 8 it adds sit at band offsets 4.83 to
         813.02 bins, so the stride's loss covers the whole band and not one end of it. Over 40 null
         nights neither realm detects a cycle, so the higher Sidak threshold that 1,243 bins demand
         absorbs the extra tests at this population — 0 of 40 states no measured increase, never a
         small rate. */
      bandBinsN: kHi - kLo + 1,
      /* Always false, and kept rather than removed: the export is a consumed contract, and `false` is
         the honest reading — the band was covered, not sampled. */
      strided: false,
      rhoLag1: +rhoLag1.toFixed(4),
      /* THE NUMBER THE BACKGROUND ACTUALLY USED. It is `rhoLag1` on a continuous series and LOWER on
         a quantised one, so a reader who sees them apart is reading the rounding error, not a
         different signal. */
      rhoBg: +rho.toFixed(4),
      // The POPULATION, beside the verdict: `coveredN` samples carried a reading and `spanN` is the
      // recorded span. A reader who sees `coveredN < spanN` knows the spectrum describes less than the
      // night, and no consumer must infer coverage from the span.
      coveredN: covered,
      spanN: n,
      /* The absence's SHAPE beside its amount. 0 on a night that measured every sample. */
      absentRunMaxN: absentRunMaxN,
      detected: ok,
      // The key is always present, so a consumer reads a reason or `null`, and never `undefined`.
      reason: null
    };
  }

  function computeHREntropy(rows) {
    /* §∅ N2-3 — `motion === 0` alone kept every row whose HR was never read. On a pulseless night
       `clean` held thousands of nulls: `mean` and `variance` coerced them to 0, the tolerance `r`
       fell to 0, `Math.abs(null - null) > 0` was false for every template, and the function published
       SampEn 0.0022 labelled "Low (regular)" — the most regular heart rate it can report, from no
       heart rate at all. The 200-sample floor now counts MEASURED HR samples. */
    var clean = rows
      .filter(function (r) {
        return r.motion === 0 && typeof r.hr === 'number' && isFinite(r.hr);
      })
      .map(function (r) {
        return r.hr;
      });
    var n = clean.length;
    if (n < 200) return null;
    // SYNTH-TEXTURE-FOLLOWUPS-III: bound the O(N²) match-count with WHOLE-NIGHT decimation, NOT a
    // head-slice. The old `clean.slice(0,1000)` (≈ first 16 min of an 8 h night) characterised only the
    // settle-in window and systematically UNDER-stated full-night HR irregularity (committed O2Ring
    // corpus: head-slice SampEn ≈0.42 vs whole-night decimation ≈1.5 — flips most nights from
    // "Low (regular)" to "High (irregular)"). Deterministic uniform stride spans the entire night at the
    // SAME O(cap²) cost; tolerance r tracks the decimated set's SD. Mirrors pulsedex-dsp.js sampEn.
    var CAP = 1000;
    var x;
    if (n > CAP) {
      var stride = Math.ceil(n / CAP);
      x = [];
      for (var di = 0; di < n; di += stride) x.push(clean[di]);
    } else {
      x = clean.slice();
    }
    var USE = x.length;
    // SD for tolerance r
    var mean =
      x.reduce(function (a, b) {
        return a + b;
      }, 0) / USE;
    var variance =
      x.reduce(function (a, v) {
        return a + (v - mean) * (v - mean);
      }, 0) / USE;
    var stdv = Math.sqrt(variance);
    var r = 0.2 * stdv;
    var m = 2;
    // Count template matches for m and m+1
    function countMatches(m, r) {
      // k<m: checks exactly m consecutive points (correct for SampEn template length)
      var cnt = 0;
      for (var i = 0; i < USE - m; i++) {
        for (var j = i + 1; j < USE - m; j++) {
          var match = true;
          for (var k = 0; k < m; k++) {
            if (Math.abs(x[i + k] - x[j + k]) > r) {
              match = false;
              break;
            }
          }
          if (match) cnt++;
        }
      }
      return cnt;
    }
    var Bm = countMatches(m, r);
    var Am = countMatches(m + 1, r);
    var sampEn = Bm > 0 && Am > 0 ? +(-Math.log(Am / Bm)).toFixed(4) : null;
    var label = sampEn === null ? '—' : sampEn < 0.5 ? 'Low (regular)' : sampEn < 1.2 ? 'Normal' : 'High (irregular)';
    return { sampEn: sampEn, sampEnLabel: label };
  }

  // Sympathetic Surge Index — combined arousal load per hour
  function computeSympSurge(rows, spikes, cross, rolling, durationHr) {
    if (!durationHr || durationHr < 0.5) return null;
    // ∅ each term is scored only when it was MEASURED; an absent one leaves the index and the rest renormalise
    // over the weights that were (`ssiBasis`), as readiness does. A spike detector that ran and found none is a
    // measured 0 (an empty array); one that never ran (null) is not.
    // Each term is limited to 0-1, so the index is 0-1 and no one term outweighs its weight: 10 spikes/h is full scale.
    var spikeRate = Array.isArray(spikes) ? Math.min(1, spikes.length / durationHr / 10) : null;
    // postDipHrResponse is mean bpm arousal — normalize to [0-1] on 0-10 bpm scale
    var postDipAct = rolling && rolling.postDipHrResponse != null ? Math.max(0, Math.min(1, rolling.postDipHrResponse / 10)) : null;
    /* ⚠️ `null / 5` is 0 in JS, so a bare `cross ? … : 0` would convert the absence above straight
       back into a number — the fabrication moved one line down rather than removed. The guard is on
       the VALUE, not on `cross` being present. */
    var aaiLoad = cross && cross.autoArousalIdx != null ? Math.min(1, cross.autoArousalIdx / 5) : null; // normalise AAI 0-5 scale
    var terms = [
      [spikeRate, 0.4],
      [postDipAct, 0.4],
      [aaiLoad, 0.2]
    ].filter(function (t) {
      return t[0] != null && isFinite(t[0]);
    });
    if (!terms.length) return null;
    var basis = terms.reduce(function (a, t) {
      return a + /** @type {number} */ (t[1]);
    }, 0);
    // with every term measured the basis is 1.0 and this is the plain weighted sum it always was
    var ssi = +(
      terms.reduce(function (a, t) {
        return a + /** @type {number} */ (t[0]) * /** @type {number} */ (t[1]);
      }, 0) / basis
    ).toFixed(3);
    // a word needs at least half of the weights; below that the value stands with its basis and no word
    var label = basis < 0.5 ? null : ssi < 0.5 ? 'Low' : 'Moderate';
    return { ssi: ssi, ssiLabel: label, ssiBasis: +basis.toFixed(2) };
  }

  // ═══════════════════════════════════════════════════════════════
  // v20.4: TIER 5 — Novel Composite/Derived Metrics
  // ═══════════════════════════════════════════════════════════════

  // Circadian HR fit — cosine fit amplitude + nadir timing
  function computeCircadianHR(rows) {
    var n = rows.length;
    if (n < 3600) return null;
    var hr = rows.map(function (r) {
      return r.hr;
    });
    // Fit y = A*cos(2π*t/T + φ) + C where T = n (full night)
    // Use least-squares for A*cos + B*sin + C
    var _sumC = 0,
      _sumS = 0,
      _sumCC = 0,
      _sumSS = 0,
      _sumCS = 0,
      sumYC = 0,
      sumYS = 0,
      _sumY = 0;
    /* §∅ N2-3 — the fit summed `y * c` over every row, so an absent HR coerced to 0: A and B fell
       to 0, `Math.atan2(0, 0)` returned 0, and the nadir landed at the exact midpoint of the night,
       reported to 0.1 h as a measured circadian trough. The sums now run over the MEASURED samples
       only, each keeping its own index so the phase stays on the night's clock, and the estimator
       divides by the measured count. Reduced coverage still yields a fit, per the owner's 2026-09-17
       ruling; the function refuses only below the same 3600-sample floor it already applies to rows,
       which is the power floor for a one-cycle fit. */
    var nMeas = 0;
    for (var i = 0; i < n; i++) {
      var y = hr[i];
      if (typeof y !== 'number' || !isFinite(y)) continue;
      var ang = (2 * Math.PI * i) / n;
      var c = Math.cos(ang),
        s = Math.sin(ang);
      nMeas++;
      _sumC += c;
      _sumS += s;
      _sumCC += c * c;
      _sumSS += s * s;
      _sumCS += c * s;
      sumYC += y * c;
      sumYS += y * s;
      _sumY += y;
    }
    if (nMeas < 3600) return null;
    /* ⚠️ MY OWN COVERAGE CONTROL FOUND THIS, AND IT IS WHY THE PROJECTION IS NOW CENTRED. Over a
       COMPLETE period Σcos and Σsin are exactly 0, so the uncentred sum cancelled the DC offset for
       free and this file relied on that. A night with a hole no longer spans a complete period, the
       offset survives, and a synthetic night of 58 ± 6 bpm with a 300 s tail gap fitted an amplitude
       of 12.34 — twice the truth. Subtracting the measured mean gives Σ(y − ȳ)·c = Σy·c − ȳ·Σc, which
       is byte-identical on a fully measured night and unbiased on a gappy one. `_sumY`, `_sumC` and
       `_sumS` were already accumulated here and read by nothing. */
    var meanY = _sumY / nMeas;
    // Simplified: A ≈ 2/n * Σ(Y−Ȳ)*cos(ωt), B ≈ 2/n * Σ(Y−Ȳ)*sin(ωt), over the measured samples
    var A = (2 / nMeas) * (sumYC - meanY * _sumC),
      B = (2 / nMeas) * (sumYS - meanY * _sumS);
    var amplitude = +Math.sqrt(A * A + B * B).toFixed(2);
    // Nadir timing: phase offset as fraction of recording
    // f(t) = A*cos(ωt) + B*sin(ωt) = R*cos(ωt − φ), φ = atan2(B, A)
    // Minimum at ωt − φ = π → t_nadir_frac = (φ + π) / (2π)
    var phaseRad = Math.atan2(B, A);
    var nadirFrac = ((phaseRad + Math.PI) / (2 * Math.PI)) % 1;
    if (nadirFrac < 0) nadirFrac += 1;
    var nadirHour = +(nadirFrac * (n / 3600)).toFixed(1);
    return { circAmplitude: amplitude, circNadirHour: nadirHour };
  }

  // SpO2 Sample Entropy (same method as HR, applied to SpO2)
  function computeSpO2Entropy(rows) {
    /* §∅ the twin of the N2-3 defect in `computeHREntropy`, left here: an absent second entered the mean,
       the SD and every template as a saturation of 0. One 60 s hole in ten minutes widened the tolerance
       until each real sample matched each other, and a night of SampEn 0.50 ("Normal") published 0.12
       ("Low(periodic)"). The 200-sample floor counts MEASURED seconds (Muse hunt A-27). */
    var spo2 = rows
      .map(function (r) {
        return r.spo2;
      })
      .filter(function (v) {
        return typeof v === 'number' && isFinite(v);
      });
    var n = spo2.length;
    if (n < 200) return null;
    // SYNTH-TEXTURE-FOLLOWUPS-III: WHOLE-NIGHT decimation, not a head-slice (see computeHREntropy).
    // `spo2.slice(0,800)` measured only the first ~13 min; corpus head-slice SampEn ≈0.04–0.17
    // ("Low(periodic)") vs whole-night decimation ≈0.4–0.8 ("Normal"). Deterministic uniform stride,
    // same O(cap²) cost, spans the whole recording. Mirrors pulsedex-dsp.js sampEn.
    var CAP = 800; // smaller for speed on SpO2
    var x;
    if (n > CAP) {
      var stride = Math.ceil(n / CAP);
      x = [];
      for (var di = 0; di < n; di += stride) x.push(spo2[di]);
    } else {
      x = spo2.slice();
    }
    var USE = x.length;
    var mean =
      x.reduce(function (a, b) {
        return a + b;
      }, 0) / USE;
    var stdv = Math.sqrt(
      x.reduce(function (a, v) {
        return a + (v - mean) * (v - mean);
      }, 0) / USE
    );
    var r = 0.15 * stdv; // tighter tolerance for SpO2 (1% resolution)
    var m = 2;
    var Bm = 0,
      Am = 0;
    for (var i = 0; i < USE - m; i++) {
      for (var j = i + 1; j < USE - m; j++) {
        var mOk = true,
          mOk1 = true;
        for (var k = 0; k <= m; k++) {
          var diff = Math.abs(x[i + k] - x[j + k]);
          if (k < m && diff > r) mOk = false;
          if (diff > r) mOk1 = false;
        }
        if (mOk) Bm++;
        if (mOk1) Am++;
      }
    }
    var spo2En = Bm > 0 && Am > 0 ? +(-Math.log(Am / Bm)).toFixed(4) : null;
    var label = spo2En === null ? '—' : spo2En < 0.3 ? 'Low(periodic)' : spo2En < 0.8 ? 'Normal' : 'High(chaotic)';
    return { spo2SampEn: spo2En, spo2EnLabel: label };
  }

  // Hypoxic Load — an own formula: ODI3 × mean dip depth × mean dip duration. It is not the area of Azarbarzin 2019.
  function computeHypoxicLoad(desat, odi3, durationHr, rows, blArr) {
    if (!odi3 || durationHr < 0.5) return null;
    // Detect ODI-3 nadir events directly from raw SpO2 (threshold-consistent with odi3)
    // HL = ODI3_rate × meanDepth × meanDuration_min
    // ODI-3-depth subset from the ONE shared detector (ceiling baseline, simple re-rise close
    // matching the legacy ODI-3 logic). DEX-EVENT-UNIFY Task A.
    var nadirEvents = [];
    var detectorRan = false;
    if (rows && rows.length > 60 && _measuredN(rows, 'spo2') > 0) {
      detectorRan = true;
      var spo2 = rows.map(function (r) {
        return r.spo2;
      });
      // FINDING 1: gate the ODI-3-depth subset on the artifact self-gate (pulse from rows.hr) so
      // hypoxicLoad excludes the SAME probe-squeeze / finger-off artifacts ODI-4 already excludes.
      var pulseSeries = rows.map(function (r) {
        return r.hr;
      });
      nadirEvents = detectDesatEventsGated(spo2, { dropPct: 3, exitPct: 3, blArr: blArr }, pulseSeries, _oxyFallSec(rows))
        .map(function (e) {
          return { depth: e.depth, duration: e.durationSec };
        })
        .filter(function (e) {
          return _has(e.depth) && _has(e.duration);
        });
    }
    var nadirCount = nadirEvents.length;
    /* ∅ the depth and the duration are MEASURED over derived events. With no detector run — `rows`
       absent or under the 60-sample floor — nothing was examined, and the old code multiplied
       `0 × 0 × 0`, published 0 and labelled it `Low` against an input that can state a high ODI-3.
       A measured zero keeps its zero: a night the detector DID read and found event-free scores 0
       honestly. A detector that found nothing while the supplied ODI-3 rate is positive is a
       DISAGREEMENT between two readings of one night, so it refuses and names which. The MEMBERS are
       nulled and the object keeps its shape, because the render chip and the two summary builders
       dereference `hypoxicLoad` behind only an `if (n.hypLoad)`. */
    var hlRefusal = !detectorRan ? (rows && rows.length > 60 ? 'spo2-not-measured' : 'rows-absent') : nadirCount === 0 && _has(odi3.rate) && odi3.rate > 0 ? 'detector-odi3-disagree' : null;
    if (hlRefusal) {
      return {
        hypoxicLoad: null,
        hlLabel: '—',
        hlReason: hlRefusal,
        hl_nadirCount: detectorRan ? 0 : null,
        hl_meanDepth: null,
        hl_meanDurSec: null
      };
    }
    var meanDepth =
      nadirCount > 0
        ? nadirEvents.reduce(function (s, e) {
            return s + e.depth;
          }, 0) / nadirCount
        : 0;
    var meanDur =
      nadirCount > 0
        ? nadirEvents.reduce(function (s, e) {
            return s + e.duration;
          }, 0) / nadirCount
        : 0;
    /* The comment here claimed a fallback to `odi3.rate` when no event was detected. The arm was
       DEAD CODE: the early return above refuses under `durationHr < 0.5`, so `durationHr > 0` always
       held and the fallback never ran. The rate is the measured event rate, and the no-event case is
       decided above. */
    var rate = +(nadirCount / durationHr).toFixed(1);
    var hl = +(rate * meanDepth * (meanDur / 60)).toFixed(3); // %·events·min/hr
    /* OXY-L4 — NO BAND. `< 1 Low, < 5 Moderate, else High` had no source, and it called a night with
       ODI-4 0 and the flag OK "High". The value stands alone until a cited band exists. */
    return { hypoxicLoad: hl, hlLabel: null, hlLabelReason: 'no-cited-band', hlReason: null, hl_nadirCount: nadirCount, hl_meanDepth: +meanDepth.toFixed(1), hl_meanDurSec: +meanDur.toFixed(0) };
  }

  // Recovery Index — mean recovery slope / mean dip slope (1=symmetric, >1=fast recovery)
  function computeRecoveryIndex(slopes) {
    if (!slopes || !slopes.meanDipSlope || !slopes.meanRecSlope) return null;
    if (slopes.meanDipSlope === 0) return null;
    var ri = +(Math.abs(slopes.meanRecSlope) / Math.abs(slopes.meanDipSlope)).toFixed(3);
    var label = ri > 1.5 ? 'Fast' : ri > 0.8 ? 'Symmetric' : 'Slow';
    return { recoveryIndex: ri, riLabel: label };
  }

  /* ∅ AN INTERVAL ACROSS A HOLE IS NOT AN INTERVAL BETWEEN TWO EVENTS (OXY-L2; owner ruling 2026-09-17:
     a discontinuity refuses). The distance from one event to the next says how regular the breathing is
     only when the record would have shown an event between them. A stretch with no SpO2 of
     OX_EVENT_HOLE_SEC or longer can hide a whole event, because the detector asks for 10 s of measured
     desaturation. A shorter hole hides none, so the interval stays and is measured on the stamps.
     A hole is rows with no reading, rows that are not in the file, or both in one stretch.
     Each entry of the result is the row index of the first reading AFTER such a hole. */
  var OX_EVENT_HOLE_SEC = 10;
  function _spo2HoleEnds(rows) {
    var ends = [],
      step = _oxyRowStepMs(rows),
      last = -1;
    for (var i = 0; i < rows.length; i++) {
      var v = rows[i] ? rows[i].spo2 : null;
      if (v == null || !isFinite(v)) continue;
      if (last >= 0) {
        var dt = _rowTMs(rows[i]) - _rowTMs(rows[last]);
        // With no usable stamps the rows with no reading are all that can be counted, at 1 Hz.
        var hole = !step || !isFinite(dt) ? i - last - 1 : (dt - step) / 1000;
        if (hole >= OX_EVENT_HOLE_SEC) ends.push(i);
      }
      last = i;
    }
    return ends;
  }
  function _holeBetween(ends, a, b) {
    for (var i = 0; i < ends.length; i++) if (ends[i] > a && ends[i] <= b) return true;
    return false;
  }
  /* Seconds from row a to row b on the stamps; the index distance when a stamp is absent, or when the
     stamps do not move from row to row (`step` 0, a file with minute stamps at 1 Hz). */
  function _rowSpanSec(rows, a, b, step) {
    if (!step) return b - a;
    var ms = rows && rows[a] && rows[b] ? _rowTMs(rows[b]) - _rowTMs(rows[a]) : NaN;
    return isFinite(ms) ? ms / 1000 : b - a;
  }

  // Breathing Irregularity — CV of inter-nadir intervals
  /* A SHAPE LABEL NEEDS A MINIMUM COUNT. Five labels below name the shape of a set of events, and each
     one printed over three or four events. The floor is the count that a nadir trend already needs
     (`NADIR_TREND_MIN_N`), stated here and not derived from the night. It is an engineering floor and
     not a literature value. Its basis: events that fall at random give a `Regular` interval label in
     11 % of draws at 3 intervals, in 4 % at 4, and in 0.1 % at 8 (40 000 draws of exponential
     intervals, population SD, CV under 0.3). The number, its spread and its count still publish. */
  var SHAPE_LABEL_MIN_N = 8;
  function _shapeLabel(n, label) {
    if (n != null && n >= SHAPE_LABEL_MIN_N) return label;
    return 'Too few events for a label (' + (n == null ? 'count unknown' : n) + ' of ' + SHAPE_LABEL_MIN_N + ')';
  }
  function computeBreathingIrregularity(desat, rows, blArr, odiDrop) {
    if (!rows || rows.length < 60) return null;
    var spo2 = rows.map(function (r) {
      return r.spo2;
    });
    // §2: dropped the vestigial `desat.nadir.count < 3` pre-gate — it gated on the simple-close,
    // self-gated nadir.count, a DIFFERENT set than the hysteresis-close inter-nadir set scored here;
    // the `nadirTimes.length < 3` check below is the real gate, on the SET THIS USES. §3 close-mode:
    // ODI-4 entry + anti-chatter HYSTERESIS close (satellite set). §1: shared p90-ceiling blArr threaded.
    var nadirTimes = detectDesatEvents(spo2, { dropPct: _odiDropOf(odiDrop), blArr: blArr }).map(function (e) {
      return e.nadirIdx;
    });
    if (nadirTimes.length < 3) return null;
    var intervals = [];
    var holes = _spo2HoleEnds(rows),
      step = _oxyRowStepMs(rows),
      acrossHole = 0;
    for (var i = 1; i < nadirTimes.length; i++) {
      if (_holeBetween(holes, nadirTimes[i - 1], nadirTimes[i])) acrossHole++;
      else intervals.push(_rowSpanSec(rows, nadirTimes[i - 1], nadirTimes[i], step));
    }
    // One interval has no spread, so its CV would read 0 and the label would say Regular.
    if (intervals.length < 2) return { biCV: null, biLabel: null, biN: intervals.length, biAcrossHole: acrossHole, biReason: 'intervals-span-absent-spo2' };
    var iMean = intervals.length
      ? intervals.reduce(function (a, b) {
          return a + b;
        }, 0) / intervals.length
      : 0;
    var iSD = Math.sqrt(
      intervals.reduce(function (a, v) {
        return a + (v - iMean) * (v - iMean);
      }, 0) / intervals.length
    );
    var biCV = iMean > 0 ? +((iSD / iMean) * 100).toFixed(1) : null;
    var label = biCV === null ? '—' : biCV < 30 ? 'Regular' : biCV < 60 ? 'Variable' : 'Irregular';
    return { biCV: biCV, biLabel: _shapeLabel(intervals.length, label), biN: intervals.length, biAcrossHole: acrossHole };
  }

  // OxyCrash — count of SpO2 drops >5% in <30s (rapid acute dips)
  function computeOxyCrash(rows) {
    var spo2 = rows.map(function (r) {
      return r.spo2;
    });
    var n = spo2.length;
    // ∅ under a minute no 30 s crash search runs — no search is no result, never a count of 0
    if (n < 60) return null;
    var crashes = 0;
    var WIN = 30;
    var cooldown = 0;
    /* §∅ N1-01 — A DELTA ACROSS A HOLE IS NOT A DELTA (residue
       2026-11-15-oxydex-oxycrash-counts-a-sensor-disappearance). `null` coerces to 0 inside `-`, so
       the sensor going absent read as `spo2[i - WIN] - 0`, a drop of the whole saturation, and the
       hole scored a crash indistinguishable from the real-crash control. §∅ names the remedy for a
       delta: SKIP THE PAIR. A crash is a statement about two seconds, and one of them was never
       recorded. `_pairs` counts the pairs that WERE examined, so a night whose SpO2 column measured
       nothing reports no crash count at all rather than a count of 0 — the same answer the `n < 60`
       refusal above gives, where no search is no result. The old `durationHr > 0 ? … : 0` tail is
       gone rather than re-spelled: `n >= 60` here makes `durationHr` positive, so that 0 stood for
       an absence the branch could never reach. */
    var _pairs = 0;
    for (var i = WIN; i < n; i++) {
      if (cooldown > 0) {
        cooldown--;
        continue;
      }
      if (!_has(spo2[i - WIN]) || !_has(spo2[i])) continue;
      _pairs++;
      if (spo2[i - WIN] - spo2[i] >= 5) {
        crashes++;
        cooldown = WIN;
      } // 30s cooldown prevents re-counting sustained drops
    }
    if (_pairs === 0) return null;
    var durationHr = _oxyLookedSec(rows).sec / 3600;
    return { oxyCrashCount: crashes, oxyCrashRate: +(crashes / durationHr).toFixed(1) };
  }

  // Nocturnal HR Dip % — (refHR - hrFloor) / refHR  (higher=better parasympathetic)
  function computeHRNoctDip(hrv, stats) {
    if (!hrv || !stats) return null;
    // Intra-night HR descent: (night mean - night floor) / night mean × 100
    // NOTE: true nocturnal dip requires daytime HR (unavailable here)
    // This measures how much HR drops from nightly mean to its lowest — NOT standard clinical dip
    /* §∅ — TWO FABRICATED CONSTANTS PRODUCED A CLINICAL-SOUNDING VERDICT. `stats.meanHr || 60`
       invented a reference heart rate and `hrv.hrFloor || refHR` then invented a floor EQUAL to it,
       so a night with no HR data at all computed `dip = (60 - 60) / 60 = 0` and was labelled
       "Low (intra-night)" — not a missing metric but a stated finding, manufactured from nothing.
       BOTH fallbacks became REACHABLE by the §∅ passes that preceded this one: `stats.meanHr` is
       null since the stats block was repaired, and `hrv.hrFloor` since #2937 stopped the JSONL
       re-load synthesising a 0. Fixing a producer moved the fabrication one function downstream —
       which is the half-wired shape in reverse, and the reason this sweep has to follow the value.
       Absent INPUT refuses (§∅ 2026-09-17): there is no dip without a reference and a floor. Every
       consumer already guards with `if (n.hrnDip)` — the CSV, the KPI, the score push and the
       narrative line — so returning null needs no consumer change; it gives those guards back the
       absence they were written for. `refHR <= 0` is refused too: `|| 60` had been masking a
       division by zero. */
    var refHR = stats.meanHr;
    var floor = hrv.hrFloor;
    if (refHR == null || !isFinite(refHR) || refHR <= 0) return null;
    if (floor == null || !isFinite(floor)) return null;
    var dip = +(((refHR - floor) / refHR) * 100).toFixed(1);
    var label = dip > 10 ? 'Good (intra-night)' : dip > 5 ? 'Moderate (intra-night)' : 'Low (intra-night)';
    return { hrnDip: dip, hrnDipLabel: label };
  }

  // Desaturation Asymmetry — mean dip slope / mean recovery slope
  // >1 = the fall is faster than the recovery; <1 = the fall is slower. The ratio names no cause: SpO₂ alone
  // does not separate an obstructive event from a central one.
  // §∅: a null slope gives no ratio. Math.abs(null) is 0, so without the guard it would read "Gradual".
  function computeDesatAsymmetry(slopes) {
    if (!slopes || slopes.meanDipSlope == null || !slopes.meanRecSlope) return null;
    var asym = +(Math.abs(slopes.meanDipSlope) / Math.abs(slopes.meanRecSlope)).toFixed(3);
    var label = asym > 1.5 ? 'Abrupt' : asym > 0.7 ? 'Symmetric' : 'Gradual';
    /* The ratio rests on the mean over fewer events: a last event can end before it recovers, and a hole
       can hide where a fall began. */
    var asymN = slopes.meanRecSlopeN == null ? null : slopes.meanDipSlopeN == null ? slopes.meanRecSlopeN : Math.min(slopes.meanDipSlopeN, slopes.meanRecSlopeN);
    return { desatAsym: asym, asymLabel: _shapeLabel(asymN, label), asymN: asymN };
  }

  // ═══════════════════════════════════════════════════════════════
  // v20.6: 8 BUG FIXES + 18 NEW METRICS (A-O) — auto-rank 5 worst metrics + clinical impression
  // ═══════════════════════════════════════════════════════════════
  function computeSmartSummary(n) {
    // Each entry: { key, label, value, displayVal, score (0=best,10=worst), sev ('g'/'w'/'r') }
    var metrics = [];

    var spo2Keys = ['minSpo2', 'meanSpo2', 't95', 't90', 'odi4', 'odi3', 'odi1', 'hb', 'sbii', 'pred3p', 'desSev', 'wtdsi', 'cdi'];
    var hrKeys = ['hrSpikes', 'nsi', 'sfi', 'hrnDip', 'rmssd', 'hrFloor'];
    var sleepKeys = ['wasoMin', 'waso', 'sleepEff', 'solMin', 'sol', 'motPct', 'lcsp', 'remProxy', 'nremDeep', 'osc', 'breathI'];
    function push(key, label, val, score, displayVal, sev) {
      if (val === null || val === undefined) return;
      var cat = spo2Keys.indexOf(key) >= 0 ? 'spo2' : hrKeys.indexOf(key) >= 0 ? 'hr' : sleepKeys.indexOf(key) >= 0 ? 'sleep' : null;
      metrics.push({ key: key, label: label, value: val, displayVal: displayVal || String(val), score: score, sev: sev || (score < 3 ? 'g' : score < 6 ? 'w' : 'r'), cat: cat });
    }

    // ── SpO2 ──
    if (n.stats) {
      var minS = n.stats.minSpo2;
      push('minSpo2', 'Min SpO₂', minS, minS >= 93 ? 0 : minS >= 90 ? 3 : minS >= 87 ? 5 : minS >= 85 ? 7 : 10, minS + '%');
      var t95 = n.stats.t95pct;
      push('t95', 'T95%', t95, t95 < 1 ? 0 : t95 < 5 ? 2 : t95 < 10 ? 4 : t95 < 20 ? 6 : t95 < 30 ? 8 : 10, t95 + '%');
      var meanS = n.stats ? n.stats.meanSpo2 : 0;
      push('meanSpo2', 'Mean SpO₂', meanS, meanS >= 96 ? 0 : meanS >= 95 ? 1 : meanS >= 94 ? 3 : meanS >= 93 ? 5 : 8, meanS + '%');
    }
    if (n.ct94) push('ct94', 'CT<94%', n.ct94.ct94Pct, n.ct94.ct94Pct < 5 ? 1 : n.ct94.ct94Pct < 15 ? 4 : n.ct94.ct94Pct < 30 ? 7 : 10, n.ct94.ct94Pct + '%');

    // ── ODI ──
    if (n.odi4) push('odi4', 'ODI-4/hr', n.odi4.rate, n.odi4.rate < 2 ? 0 : n.odi4.rate < 5 ? 2 : n.odi4.rate < 15 ? 5 : n.odi4.rate < 30 ? 8 : 10, n.odi4.rate + '/hr');
    if (n.odi3) push('odi3', 'ODI-3/hr', n.odi3.rate, n.odi3.rate < 3 ? 0 : n.odi3.rate < 8 ? 2 : n.odi3.rate < 20 ? 5 : n.odi3.rate < 35 ? 8 : 10, n.odi3.rate + '/hr');
    /* §∅ — `null < 10` is TRUE, so an unindexable night would have taken the BEST bucket. */
    if (n.odi1 && n.odi1.odi1Rate != null) push('odi1', 'ODI-1/hr', n.odi1.odi1Rate, n.odi1.odi1Rate < 10 ? 0 : n.odi1.odi1Rate < 20 ? 2 : n.odi1.odi1Rate < 40 ? 5 : 8, n.odi1.odi1Rate + '/hr');

    // ── Breathing disruption ──
    /* §∅ — `episodeCount` is null when the SpO2 channel reported nothing, and the guard matches the
       `odi1` line above: `push` drops a null value, and the display string must not read "null eps". */
    if (n.osc && n.osc.episodeCount != null)
      push(
        'pbEp',
        'PB Episodes',
        n.osc.episodeCount,
        n.osc.episodeCount === 0 ? 0 : n.osc.episodeCount < 3 ? 1 : n.osc.episodeCount < 8 ? 4 : n.osc.episodeCount < 15 ? 7 : 10,
        n.osc.episodeCount + ' eps'
      );
    /* §∅ — `push` drops a null value, and the display string it is handed must not read
       "null%" if a later edit moves that check. The guard states the refusal at the site. */
    if (n.rolling && n.rolling.worst10minSpo2 != null)
      push(
        'worst10',
        'Worst 10min SpO₂',
        n.rolling.worst10minSpo2,
        n.rolling.worst10minSpo2 >= 95 ? 0 : n.rolling.worst10minSpo2 >= 93 ? 2 : n.rolling.worst10minSpo2 >= 90 ? 5 : n.rolling.worst10minSpo2 >= 87 ? 7 : 10,
        n.rolling.worst10minSpo2 + '%'
      );
    if (n.rolling && n.rolling.cdi != null)
      push('cdi', 'CDI/hr', n.rolling.cdi, n.rolling.cdi < 3 ? 0 : n.rolling.cdi < 8 ? 2 : n.rolling.cdi < 15 ? 5 : n.rolling.cdi < 25 ? 7 : 10, n.rolling.cdi + '/hr');
    if (n.oxyCrash)
      push(
        'oxyCrash',
        'OxyCrash/hr',
        n.oxyCrash.oxyCrashRate,
        n.oxyCrash.oxyCrashRate < 1 ? 0 : n.oxyCrash.oxyCrashRate < 3 ? 3 : n.oxyCrash.oxyCrashRate < 6 ? 6 : 10,
        n.oxyCrash.oxyCrashRate + '/hr'
      );

    // ── Hypoxic burden ──
    /* §∅ — `null < 0.5` is TRUE, so an unmeasured burden would have scored the BEST bucket. */
    if (n.hb && n.hb.rate != null) push('hbRate', 'Hypoxic Burden', n.hb.rate, n.hb.rate < 0.5 ? 0 : n.hb.rate < 2 ? 2 : n.hb.rate < 5 ? 5 : n.hb.rate < 10 ? 7 : 10, n.hb.rate + '%-min/hr');
    /* OXY-L4 — Hypoxic Load is not ranked. Its score came from an uncited band, and on a night with ODI-4 0
       and the flag OK it led the impression: "Clean night: hypoxic load 10". */

    // ── AHI estimate ──
    /* The Lapat estimate, not `ahiODI4`: the two must not read as two answers to one question. The grade
       reads the rounded value, so the band and the printed number cannot disagree at an edge. */
    if (n.ahiEst && n.ahiEst.ahiLapatA2a != null) {
      var lapatAhi = +n.ahiEst.ahiLapatA2a.toFixed(1);
      push('ahiLapatA2a', 'AHI Estimate', lapatAhi, lapatAhi < 5 ? 0 : lapatAhi < 15 ? 3 : lapatAhi < 30 ? 6 : 9, lapatAhi);
    }

    // ── Sleep quality ──
    if (n.sleepArch) {
      if (n.sleepArch.wasoMin !== null)
        push('waso', 'WASO', n.sleepArch.wasoMin, n.sleepArch.wasoMin < 5 ? 0 : n.sleepArch.wasoMin < 15 ? 2 : n.sleepArch.wasoMin < 30 ? 5 : 8, n.sleepArch.wasoMin + 'm');
      if (n.sleepArch.solMin !== null)
        push('sol', 'Sleep Onset', n.sleepArch.solMin, n.sleepArch.solMin < 10 ? 0 : n.sleepArch.solMin < 20 ? 2 : n.sleepArch.solMin < 30 ? 4 : 7, n.sleepArch.solMin + 'm');
    } else if (n.motSleep) {
      if (n.motSleep.wasoPct != null) push('waso', 'WASO %', n.motSleep.wasoPct, n.motSleep.wasoPct < 5 ? 0 : n.motSleep.wasoPct < 15 ? 2 : n.motSleep.wasoPct < 30 ? 5 : 8, n.motSleep.wasoPct + '%');
      if (n.motSleep.sleepEff != null)
        push('sleepEff', 'Sleep Eff', n.motSleep.sleepEff, n.motSleep.sleepEff >= 95 ? 0 : n.motSleep.sleepEff >= 90 ? 1 : n.motSleep.sleepEff >= 80 ? 4 : 7, n.motSleep.sleepEff + '%');
    }

    // ── Autonomic / HR ──
    /* §∅ — `null < 20` is TRUE, so an NSI nobody could compute would have scored the BEST bucket. */
    if (n.comp && n.comp.nsi != null) push('nsi', 'NSI', n.comp.nsi, n.comp.nsi < 20 ? 0 : n.comp.nsi < 40 ? 2 : n.comp.nsi < 60 ? 5 : n.comp.nsi < 80 ? 7 : 10, n.comp.nsi);
    if (n.ssi) push('ssi', 'Symp Surge', n.ssi.ssi, n.ssi.ssi < 0.3 ? 0 : n.ssi.ssi < 0.8 ? 2 : 5, n.ssi.ssi);
    if (n.cross && n.cross.autoArousalIdx != null)
      push('aai', 'AAI', n.cross.autoArousalIdx, n.cross.autoArousalIdx < 1 ? 0 : n.cross.autoArousalIdx < 3 ? 2 : n.cross.autoArousalIdx < 6 ? 5 : 8, n.cross.autoArousalIdx);
    if (n.hrnDip)
      push(
        'hrnDip',
        'Noct HR Dip',
        n.hrnDip.hrnDip,
        n.hrnDip.hrnDip > 10 ? 0 : n.hrnDip.hrnDip > 5 ? 3 : n.hrnDip.hrnDip > 2 ? 6 : 9,
        n.hrnDip.hrnDip + '%',
        n.hrnDip.hrnDip > 10 ? 'g' : n.hrnDip.hrnDip > 5 ? 'w' : 'r'
      );

    // ── Signal quality ──
    // DFA computed on SpO2 — always >1.0, HR-DFA thresholds inapplicable. Excluded from score.
    if (n.recIdx)
      push(
        'recIdx',
        'Recovery Idx',
        n.recIdx.recoveryIndex,
        n.recIdx.recoveryIndex > 1.5 ? 0 : n.recIdx.recoveryIndex > 0.8 ? 2 : n.recIdx.recoveryIndex > 0.5 ? 5 : 8,
        n.recIdx.recoveryIndex,
        n.recIdx.recoveryIndex > 1.5 ? 'g' : n.recIdx.recoveryIndex > 0.8 ? 'w' : 'r'
      );

    // ── Literature-validated severity indices ──
    if (n.sbii && n.sbii.sbii != null) {
      var _sq = n.sbii.sbiiQ || '';
      push(
        'sbii',
        'SBII',
        n.sbii.sbii,
        _sq === 'Q5(high)' ? 10 : _sq === 'Q4' ? 7 : _sq === 'Q3' ? 4 : _sq === 'Q2' ? 1 : 0,
        n.sbii.sbii + ' %²·min/hr',
        _sq === 'Q5(high)' ? 'r' : _sq === 'Q4' ? 'w' : 'g'
      );
    }
    if (n.pred3p && n.pred3p.pred3p != null) {
      var _pq = n.pred3p.pred3pQ || '';
      push(
        'pred3p',
        'pRED-3p',
        n.pred3p.pred3p,
        _pq === 'Q5(high)' ? 10 : _pq === 'Q4' ? 7 : _pq === 'Q3' ? 4 : _pq === 'Q2' ? 1 : 0,
        n.pred3p.pred3p + '%',
        _pq === 'Q5(high)' ? 'r' : _pq === 'Q4' ? 'w' : 'g'
      );
    }
    if (n.desSev && n.desSev.desSev != null) push('desSev', 'DesSev', n.desSev.desSev, n.desSev.desSev < 5 ? 0 : n.desSev.desSev < 15 ? 3 : n.desSev.desSev < 30 ? 6 : 9, n.desSev.desSev + '%-min/hr');
    if (n.spo2Adv && n.spo2Adv.wtdsi != null) push('wtdsi', 'WtDSI', n.spo2Adv.wtdsi, n.spo2Adv.wtdsi < 1 ? 0 : n.spo2Adv.wtdsi < 3 ? 2 : n.spo2Adv.wtdsi < 5 ? 5 : 9, n.spo2Adv.wtdsi);

    if (n.patScore) {
      if (n.patScore.csScore > 0) push('cs', 'Cheyne-Stokes', n.patScore.csScore, n.patScore.csScore * 3, n.patScore.csLabel, n.patScore.csScore === 1 ? 'w' : 'r');
    }

    // ── Sort by score descending, take top 5 ──
    metrics.sort(function (a, b) {
      return b.score - a.score;
    });
    return _oxySummaryOf(n, metrics);
  }
  // The score, the sentence and the five first findings of a ranked list.
  function _oxySummaryOf(n, ranked) {
    var top5 = ranked.slice(0, 5);

    // ── Generate one-line clinical impression ──
    /* The labels of the metrics the sentence prints a number for, collected by `buildImpression`
       itself (see the comment on its `citesOut` parameter). A NEW FIELD beside the unchanged string,
       so a consumer that reads only `impression` is unaffected. */
    var impressionCites = [];
    var impression = buildImpression(n, top5, ranked, impressionCites);

    return {
      ranked: ranked,
      top5: top5,
      impression: impression,
      impressionCites: impressionCites,
      // ∅ ABSENCE-SURVEY d975e352ce7b: with nothing scoreable this was 0, the HEALTHY end of the 0-10 scale; null,
      // as buildImpression already says "insufficient" for the same condition (cf. #3283's COMPLETE).
      overallScore: top5.length
        ? Math.round(
            top5.reduce(function (a, m) {
              return a + m.score;
            }, 0) / top5.length
          )
        : null
    };
  }

  /* §🎫 — `citesOut` IS AN OPTIONAL FOURTH PARAMETER, and it collects the registry LABEL of every
     metric this sentence prints a NUMBER for. The impression is one DSP-built string, so a render file
     cannot place a disc before each number inside it, and the numbers went out unbadged (row
     `2026-12-01-oxydex-impression-prose-carries-unbadged-numbers`). The reader of the list badges the
     BLOCK with the weakest grade in it.
     THE LIST IS COLLECTED HERE AND NOT MIRRORED BY A SECOND READER. A sibling function re-deriving
     "which metrics did it cite" would have to re-walk the `context` cascade below, and the day a
     branch moves the two disagree silently — a disc then states the grade of a metric the sentence
     does not name. Every `cite()` call sits beside the text it describes. The branches that print no
     number ('otherwise stable baseline', 'high PB burden', the isolated-finding clause) cite nothing,
     which is why this is not simply `top5`.
     Back-compatible: the parameter is last and optional, and the return value is unchanged. */
  function buildImpression(n, top5, all, citesOut) {
    var cite = function (lbl) {
      if (citesOut && lbl && citesOut.indexOf(lbl) < 0) citesOut.push(lbl);
    };
    if (!top5.length) return 'Insufficient data for clinical impression.';

    var parts = [];
    var worstKey = top5[0].key;
    var worstScore = top5[0].score;

    // Overall severity opener. Guardrail: the all-metric average can read 'clean' while a
    // single metric is red — never label a night clean/mild when its worst finding is severe
    // (would print e.g. "Clean night: severe desaturation"). Floor severity to the lead.
    var avgScore =
      all.reduce(function (a, m) {
        return a + m.score;
      }, 0) / Math.max(all.length, 1);
    /* MULTINIGHT-CORPUS-FINDINGS §4 — the guardrail had swallowed the whole ladder. Gating
       `Clean night` on `worstScore < 4` and `Mild disruption` on `< 6` is unreachable in practice:
       with 28 ranked metrics SOMETHING always scores 8-10, so across a 37-night corpus every single
       night printed `Moderate burden` while `avgScore` — the statistic actually driving it — ranged
       1.19 to 5.21. A label constant over a 4.4x spread carries no information; it reads as a
       verdict and is really a formatting artifact.

       The guardrail's INTENT is kept: never call a night clean while a finding on it is severe.
       What changes is its strength. It now floors only on a 10 — a metric at the very top of its
       scale — instead of on anything >= 4/6. An 8 is common enough to be the worst finding on the
       corpus's QUIETEST night (2026-07-21: ODI3 0.8/h, T90 0.2 %, nadir 90 %), so treating an 8 as
       disqualifying is exactly what collapsed the vocabulary. The lead finding still opens the
       sentence either way, so a quiet night carrying one red metric reads
       `Mild disruption: nadir SpO2 84%` — the severity word describes the night, the clause names
       what was found, and neither has to lie for the other.

       Bands are read off the observed distribution rather than left at their original guesses.
       Owner-ratified 2026-07-29. */
    var severity;
    if (avgScore < 2 && worstScore < 10) severity = 'Clean night';
    else if (avgScore < 3 && worstScore < 10) severity = 'Mild disruption';
    else if (avgScore < 4.5) severity = 'Moderate burden';
    else severity = 'Significant burden';
    // B6: below the measured-share floor a night is never called clean; a burden found stays found.
    var shareN = measuredShare(n.stats);
    var lowShare = shareN != null && shareN < MEASURED_SHARE_FLOOR;
    if (lowShare && severity === 'Clean night') severity = 'Not fully assessed';
    /* A night with no green ODI-4 band, or with a lowest value below 90 %, is quiet and not clean (Tern,
       #29322). `minSpo2` is the gated nadir here. The words change and no score does. */
    if (severity === 'Clean night') {
      if (_oxyOdiBand(n.odi4 ? n.odi4.rate : null) === 'good' && _oxyOdiShownBand(n.odi4) == null) severity = 'Quiet night with falls left out';
      else if (n.stats && n.stats.minSpo2 != null && n.stats.minSpo2 < 90) severity = 'Quiet night with a low value';
    }
    var isolatedSevere = avgScore < 4 && worstScore >= 6; // mostly-clean night, one red finding

    // Lead finding
    var leads = {
      minSpo2: function () {
        return n.stats ? 'nadir SpO₂ ' + n.stats.minSpo2 + '%' : 'nadir unavailable';
      },
      t95: function () {
        return n.stats ? 'T95 ' + n.stats.t95pct + '%' : 'T95 unavailable';
      },
      odi4: function () {
        return n.odi4 && n.odi4.rate != null ? 'ODI-4 ' + n.odi4.rate + '/hr' : 'ODI-4 unavailable';
      },
      pbEp: function () {
        return n.osc ? n.osc.episodeCount + ' PB episodes' : 'PB data unavailable';
      },
      worst10: function () {
        // ∅ null reaches the reader as the text "null%" unless the absence is stated.
        return n.rolling && n.rolling.worst10minSpo2 != null ? 'worst 10-min SpO₂ ' + n.rolling.worst10minSpo2 + '%' : 'worst 10-min SpO₂ unavailable';
      },
      cdi: function () {
        return n.rolling && n.rolling.cdi != null ? 'CDI ' + n.rolling.cdi + '/hr' : 'CDI unavailable';
      },
      nsi: function () {
        return n.comp && n.comp.nsi != null ? 'NSI ' + n.comp.nsi : 'NSI unavailable';
      },
      waso: function () {
        return n.sleepArch && n.sleepArch.wasoMin != null ? 'WASO ' + n.sleepArch.wasoMin + 'm' : 'WASO —';
      },
      dfa: function () {
        return n.dfa ? 'DFA α1 ' + n.dfa.alpha1 : 'DFA unavailable';
      },
      hbRate: function () {
        return n.hb && n.hb.rate != null ? 'HB rate ' + n.hb.rate + ' %-min/hr' : 'HB unavailable';
      },
      oxyCrash: function () {
        return n.oxyCrash ? 'OxyCrash ' + n.oxyCrash.oxyCrashRate + '/hr' : 'OxyCrash unavailable';
      },
      ahiLapatA2a: function () {
        return n.ahiEst && n.ahiEst.ahiLapatA2a != null ? 'AHI est. ' + n.ahiEst.ahiLapatA2a.toFixed(1) : 'AHI unavailable';
      },
      cs: function () {
        /* Read "CS pattern probable (Likely)" before the fix — a likelihood asserted twice, from a
           score that cannot support it once. Now a bare VALUE, in the same shape as the sibling leads
           ("HB rate 12 %-min/hr", "AHI est. 14"). Deliberately terser than the context qualifier: the
           first regeneration against the real corpus emitted the caveat here too and the impression
           read the identical sentence twice ("… CS pattern indicators 3/3 — screening signal, no
           periodicity test; CS pattern indicators 3/3 — screening signal, no periodicity test."). The
           lead carries the count; the context line carries the caveat, once. */
        return n.patScore && n.patScore.csScore != null ? 'CS indicators ' + n.patScore.csScore + '/3' : 'CS unavailable';
      },
      hrnDip: function () {
        return n.hrnDip ? 'blunted nocturnal HR dip ' + n.hrnDip.hrnDip + '%' : 'HR dip unavailable';
      },
      recIdx: function () {
        return n.recIdx ? 'impaired SpO₂ recovery (idx ' + n.recIdx.recoveryIndex + ')' : 'recIdx unavailable';
      }
    };

    var leadTxt = leads[worstKey] ? leads[worstKey]() : top5[0].label + ' ' + top5[0].displayVal;
    cite(top5[0].label);

    // Supporting finding
    var supportTxt = top5.length > 1 ? (leads[top5[1].key] ? leads[top5[1].key]() : top5[1].label + ' ' + top5[1].displayVal) : '';
    if (supportTxt) cite(top5[1].label);

    /* Context qualifier — an OBSERVATION, never an instruction (OXYDEX-PB-OVERCALL §4 item 3).
       These two lines used to read "CS pattern likely — review CPAP pressure" and "UARS pattern —
       consider UARS protocol". Both prescribed a therapy action off a 0-3 heuristic score, and the CS
       one fired on 25 of the 37 corpus nights (68 %). Two things were wrong with that:

         1. It prescribed. A one-line impression telling two thirds of nights to review CPAP pressure is
            an instruction the evidence cannot carry, and this suite is explicitly not a medical device.
         2. "likely" overclaimed. §5.1 measured what the detector under `csScore` actually gates on:
            `detectOscillations` has NO periodicity test at all — no cycle-length criterion (cycleLen is
            computed into meta AFTER the decision and gates nothing), no crescendo-decrescendo, and it
            counts crossings of an ABSOLUTE 95 % level. On a corpus whose overnight mean is 94.6-96.6 %
            the trace straddles that line all night, and 1 Hz oximetry reports INTEGERS — so a value
            dithering 94/95/96 crosses continually with no breathing periodicity whatever. The episode
            count correlates r = 0.893 with time below 95 % and r = -0.821 with mean SpO2. It is
            measuring mild hypoxemia burden, which is a real quantity but not the one "Cheyne-Stokes"
            names.

       So the surface now states the score it actually has and what that score is not. The score itself,
       its 0-3 ladder and the >= 2 gate are UNCHANGED — this is a wording fix, not a retune. §5.2 found
       no defensible threshold on this corpus, so retuning would be guessing; naming the thing honestly
       does not require a number nobody can derive. */
    var context = '';
    if (n.patScore && n.patScore.csScore >= 2) {
      context = '; CS pattern indicators ' + n.patScore.csScore + '/3 — screening signal, no periodicity test';
      cite('CS Score');
    } else if (n.stab && n.stab.score != null && n.stab.score >= 80) context = '; otherwise stable baseline';
    else if (n.osc && n.osc.episodeCount >= 10) context = '; high PB burden';

    parts.push(severity + ': ' + leadTxt);
    if (lowShare && shareN != null) parts.push('SpO₂ measured on ' + Math.round(shareN * 1000) / 10 + '% of the recording');
    if (isolatedSevere && !supportTxt && !lowShare) parts.push('otherwise an isolated finding on a quiet night');
    if (supportTxt) parts.push(supportTxt);

    return parts.join(', ') + context + '.';
  }

  /* ⚠️ processNight OWNS `rows` FROM HERE ON. `trimSensorWarmup` splices head and tail rows out of the
     caller's array and `cleanArtifactHR` rewrites HR values in place — deliberately, so every reader
     below sees one trimmed night (the block on trimSensorWarmup says why). The consequence for a
     CALLER: after this returns, `rows` is shorter and shifted, so an index you took before the call no
     longer names the sample it named. Measured 2026-09-20: the NSRR OX-stat validator masked `rows[i]`
     against a status channel AFTER this call and was misaligned on every record the trim touched (10
     rows on one, 164 on another) — residue 2026-09-20-processnight-mutates-its-input. If you need the
     pre-call array, keep your own copy; if you read `rows` after the call, you are reading the night as
     the detector saw it, which is the right population to pair with the verdicts (pb-operating-point
     does exactly that, and says so). */
  /* ── THE EDGE-SETTLE FLOOR (EDGE-SETTLE-FLOOR-2026-10-18, items 2 and 3) ─────────────────────────
     The ring still settles after `trimSensorWarmup` removed its frozen placeholder rows. A metric
     reads the rows from `t0Ms + start floor` to `last stamp - end floor`. The floor applies on the
     app road and on `compute`, through `params.settle`. A direct `processNight` call keeps every row:
     the NSRR tools feed it a polysomnograph's SpO2, and no settle floor was measured on that sensor.

     The caller's array is not cut. `firstRow` is the index of the first row a metric reads. */
  /** @param {any[]} rows @param {any} t0Ms @returns {any} */
  function oxySettlePlan(rows, t0Ms) {
    var ES = DexKernel.EDGE_SETTLE,
      F = ES.oxy,
      n = rows.length,
      endMs = null,
      plan = { applied: false, reason: /** @type {string|null} */ (null), sensor: F.sensor, startFloorSec: F.startSec, endFloorSec: F.endSec };
    for (var q = n - 1; q >= 0 && endMs == null; q--) if (rows[q] && rows[q].tMs != null && isFinite(rows[q].tMs)) endMs = rows[q].tMs;
    plan.firstRow = 0;
    plan.endRow = n;
    plan.computeStartMs = t0Ms;
    plan.computeEndMs = endMs;
    if (t0Ms == null || !isFinite(t0Ms) || endMs == null) {
      plan.reason = 'no-stamped-rows';
      return plan;
    }
    var from = t0Ms + F.startSec * 1000,
      to = endMs - F.endSec * 1000;
    if (!(to - from >= ES.MIN_SPAN_SEC * 1000)) {
      plan.reason = 'recording-shorter-than-floors';
      return plan;
    }
    var a = 0,
      b = n;
    while (a < n && !(rows[a].tMs != null && rows[a].tMs >= from)) a++;
    while (b > a && !(rows[b - 1].tMs != null && rows[b - 1].tMs <= to)) b--;
    /* A hole can leave almost no rows between the floors. The night builder needs 60 rows. */
    if (b - a < 60) {
      plan.reason = 'too-few-rows-between-floors';
      return plan;
    }
    plan.applied = true;
    plan.firstRow = a;
    plan.endRow = b;
    plan.computeStartMs = from;
    plan.computeEndMs = to;
    return plan;
  }

  /* An exported event names its row in the RECORDING, so a consumer that lays it over the 1 Hz series
     lands on the event. Two lists can share one event object, and each object moves once. */
  function _oxyShiftEventRows(lists, by) {
    var seen = new Set();
    lists.forEach(function (list) {
      (Array.isArray(list) ? list : []).forEach(function (ev) {
        if (!ev || seen.has(ev)) return;
        seen.add(ev);
        ['startIdx', 'nadirIdx', 'endIdx', 'onset'].forEach(function (k) {
          if (typeof ev[k] === 'number') ev[k] += by;
        });
      });
    });
  }

  /** @param {any} night @returns {any} */
  function oxySettleExportKeys(night) {
    var p = night && night.settle;
    if (!p) return {};
    return {
      computeStartMs: p.computeStartMs,
      computeEndMs: p.computeEndMs,
      edgeSettle: { applied: p.applied, reason: p.reason, sensor: p.sensor, startFloorSec: p.startFloorSec, endFloorSec: p.endFloorSec },
      epochGridStartMs: night.epochGrid ? night.epochGrid.startMs : null,
      epochGridSource: night.epochGrid ? night.epochGrid.source : null
    };
  }

  /* OXY-L1 — ONE ROW IS NOT ONE SECOND. The event detector, every rate and most durations below count
     ROWS and read the count as seconds. A ring set to store one point each 4 s then published ODI 0 with
     the flag OK, and at 2 s the ODI came out twice its value. `_oxyOneHz` puts such a recording on the
     1 s grid that those counts assume, in one place.
     · The step is the median over ALL the steps, zeros included. A file whose stamps hold minutes only
       has many rows on one stamp, so its median is 0 and this function claims nothing about it.
     · A reading is held for one step at most, so a hole in the file stays a hole.
     · Above 4 s the hold is no answer. On a synthetic night of 22 s dips, true ODI-4 9.6 /h, a 4 s step
       reads 9.6 and a 5 s step reads 3.8: the detector asks for 10 s of desaturation and too few readings
       fall inside one dip. That recording is refused by name. */
  /* METRIC AUDIT D1 — the hold began at 1.5 s, so a 1.25 s step published ODI-4 12.5 for a true 10, and a
     0.5 s step published 5. A step within 10 % of 1 s is stamp jitter and those rows stay as they are.
     A faster file keeps ONE real reading for each second (`_oxyThin`); no reading is averaged. */
  var OX_STEP_HOLD_MIN_MS = 1100,
    OX_STEP_THIN_MAX_MS = 900,
    OX_STEP_HOLD_MAX_MS = 4000;
  function _oxyRowStepMs(rows) {
    var steps = [];
    for (var i = 1; i < (rows ? rows.length : 0); i++) {
      var dt = _rowTMs(rows[i]) - _rowTMs(rows[i - 1]);
      if (isFinite(dt) && dt >= 0) steps.push(dt);
    }
    if (!steps.length) return null;
    steps.sort(function (a, b) {
      return a - b;
    });
    return steps[steps.length >> 1];
  }
  /** True when the stamps give a row step. Minute stamps, and no stamps, give none. */
  function _oxyStampsMove(rows) {
    var step = _oxyRowStepMs(rows);
    return step != null && step > 0;
  }
  /** Null when the ODI family can read this row step, else the reason in words. */
  function oxyCadenceRefusal(rows) {
    var step = _oxyRowStepMs(rows);
    if (step == null || step <= OX_STEP_HOLD_MAX_MS) return null;
    return 'cadence-too-coarse: one reading each ' + +(step / 1000).toFixed(1) + ' s; desaturation events need one each ' + OX_STEP_HOLD_MAX_MS / 1000 + ' s or faster';
  }
  /** The step of a file with more than one row in a second, else null. The MEAN decides, because 0.5 s rows
      with whole-second stamps have steps of 0 and 1 s. A file with minute stamps answers null: its stamps
      cannot place a row in a second. @param {any[]} rows @returns {number|null} */
  function _oxyFastStepMs(rows) {
    var sum = 0,
      c = 0,
      pos = [];
    for (var i = 1; i < (rows ? rows.length : 0); i++) {
      var dt = _rowTMs(rows[i]) - _rowTMs(rows[i - 1]);
      if (!isFinite(dt) || dt < 0) continue;
      if (dt > 0) pos.push(dt);
      if (dt > OX_BRIDGE_MAX_MS) continue; // a hole says nothing about the step
      sum += dt;
      c++;
    }
    pos.sort(function (a, b) {
      return a - b;
    });
    if (!c || !pos.length || pos[pos.length >> 1] > OX_BRIDGE_MAX_MS) return null;
    return sum / c < OX_STEP_THIN_MAX_MS ? sum / c : null;
  }
  /** One row for each second: the first row, with a channel it does not hold taken from the next row of the
      SAME second that holds it. A second with no reading stays absent. */
  function _oxyThin(rows, step) {
    var out = /** @type {any} */ ([]),
      t0 = NaN,
      at = NaN,
      own = false;
    for (var i = 0; i < rows.length; i++) {
      var t = _rowTMs(rows[i]);
      if (!isFinite(t0)) t0 = t;
      var sec = Math.floor((t - t0) / 1000);
      if (!out.length || !isFinite(sec) || sec !== at) {
        out.push(rows[i]);
        at = sec;
        own = false;
        continue;
      }
      var kept = out[out.length - 1];
      ['spo2', 'hr', 'motion'].forEach(function (key) {
        if (kept[key] != null || rows[i][key] == null) return;
        if (!own) out[out.length - 1] = kept = Object.assign({}, kept);
        own = true;
        kept[key] = rows[i][key];
      });
    }
    _oxyCopyFacts(rows, out);
    out.thinnedStepMs = Math.round(step);
    return out;
  }
  // The parser hangs its own facts on the array (the dropped-row ledger, the source flags).
  function _oxyCopyFacts(from, to) {
    Object.keys(from).forEach(function (key) {
      if (!/^\d+$/.test(key)) to[key] = from[key];
    });
  }

  /* METRIC AUDIT D1 — THE HOURS OF AN EVENT RATE ARE THE HOURS IN WHICH AN EVENT COULD BE SEEN.
     The rates divided by the count of measured rows. The detector goes across a short absence and still
     counts the dip once, so with each third row absent the count stayed and the hours shrank: 15 /h for a
     true 10. An absence shorter than the shortest scored event (10 s) cannot hide one by its length alone, so its
     seconds count as looked at. (The 10 s rule counts measured seconds, so a short event with many absent
     rows can still be lost.) A longer absence can, so it adds nothing, as before.
     Time comes from the stamps. A file whose stamps cannot give it (minutes only, or none) uses the row
     distance. `bridgedSec` is the part that no reading covers, published beside the rate. */
  var OX_BRIDGE_MAX_MS = 10000;
  /** @param {any[]} rows @returns {{ sec: number, bridgedSec: number }} */
  function _oxyLookedSec(rows) {
    var stamped = _oxyStampsMove(rows),
      last = -1,
      ms = 0,
      measured = 0;
    for (var i = 0; i < (rows ? rows.length : 0); i++) {
      if (!rows[i] || rows[i].spo2 == null || !isFinite(rows[i].spo2)) continue;
      measured++;
      if (last >= 0) {
        var dt = stamped ? _rowTMs(rows[i]) - _rowTMs(rows[last]) : NaN;
        if (!isFinite(dt) || dt < 0) dt = (i - last) * 1000;
        ms += dt <= OX_BRIDGE_MAX_MS ? dt : 1000;
      }
      last = i;
    }
    if (measured) ms += 1000; // the last reading holds its own second
    var sec = Math.round(ms / 1000);
    return { sec: sec, bridgedSec: Math.max(0, sec - measured) };
  }

  /** The seconds over which each row fell from the second row before it: the time between the two by their
      stamps, and at least the step of a held file, because all of one step falls between two held rows. Never
      under 2. Null when the stamps cannot tell (minutes only, or none): then two rows are 2 s. */
  function _oxyFallSec(rows) {
    if (!_oxyStampsMove(rows)) return null;
    var least = Math.max(2000, /** @type {any} */ (rows).heldStepMs || 0);
    return rows.map(function (r, i) {
      var dt = i < 2 ? NaN : _rowTMs(r) - _rowTMs(rows[i - 2]);
      return (dt > least ? dt : least) / 1000;
    });
  }

  /** The seconds of (from, to] that the FILE has no row for. Null when the stamps cannot tell. */
  function _oxyHoleSec(rows, stamped, from, to) {
    if (!stamped) return null;
    var hole = 0;
    for (var i = from + 1; i <= to; i++) {
      var dt = _rowTMs(rows[i]) - _rowTMs(rows[i - 1]);
      if (!isFinite(dt) || dt < 0) return null;
      // A held row and the next real one can be 1.5 s apart, and that is no hole.
      if (dt >= 1900) hole += Math.round(dt / 1000) - 1;
    }
    return hole;
  }

  function _oxyOneHz(rows) {
    var fast = _oxyFastStepMs(rows);
    if (fast != null) return _oxyThin(rows, fast);
    var step = _oxyRowStepMs(rows);
    if (step == null || step < OX_STEP_HOLD_MIN_MS) return rows;
    var out = /** @type {any} */ ([]);
    for (var i = 0; i < rows.length; i++) {
      var t = _rowTMs(rows[i]),
        next = i + 1 < rows.length ? _rowTMs(rows[i + 1]) - t : step;
      out.push(rows[i]);
      if (!isFinite(t) || !isFinite(next)) continue;
      // Rounded on the time from the first row, so a step of 2.5 s gives 3 rows and then 2, not 3 each time.
      var at = t - _rowTMs(rows[0]);
      var held = Math.round((at + Math.min(next, step)) / 1000) - Math.round(at / 1000);
      for (var k = 1; k < held; k++) out.push(Object.assign({}, rows[i], { tMs: t + k * 1000, t: new Date(t + k * 1000) }));
    }
    _oxyCopyFacts(rows, out);
    out.heldStepMs = step;
    return out;
  }

  function processNight(rows, fname, params) {
    /* THE ODI CRITERION INJECTION POINT (residue 2026-09-13-odi-threshold-has-no-injection-point).
       `params` is OPTIONAL and LAST, so every call written before it existed is unchanged — and with it
       absent the resolved criterion IS `DexKernel.K.ODI_DROP`, read here and threaded from this one site,
       so the published night is byte-identical. `K` is not unfrozen and nothing writes to it.
       It FAILS CLOSED in two directions, because a criterion that silently falls back is worse than none:
       a `dropPct` that is present but not a finite positive number REFUSES (a caller asking for a
       criterion must never be handed the default under its own name), and an unknown key REFUSES (a sweep
       passing `minSec` would otherwise read as honoured while the detector ignored it).
       One override, one coherent night: the criterion reaches EVERY ODI-family helper this function calls
       (slopes, rolling, breathing irregularity, desat profile, advanced, SBII, severity), not just the
       headline, because an ODI-4 computed at 3 % beside a severity family still at 4 % is a night no
       reader could interpret. `odi3` keeps its literal 3 % — it is its own named index, not this
       criterion — so an override of 3 makes the two agree by arithmetic, which `odiCriterion` records. */
    var odiDrop = DexKernel.K.ODI_DROP;
    if (params != null) {
      var _okKeys = { dropPct: 1, settle: 1, epochWindow: 1 };
      for (var _k in params) {
        if (Object.prototype.hasOwnProperty.call(params, _k) && !_okKeys[_k]) {
          throw new Error('processNight: unknown params key "' + _k + '" — the only keys are dropPct, settle and epochWindow');
        }
      }
      if (Object.prototype.hasOwnProperty.call(params, 'dropPct') && params.dropPct != null) {
        if (typeof params.dropPct !== 'number' || !isFinite(params.dropPct) || params.dropPct <= 0) {
          throw new Error('processNight: params.dropPct must be a finite number > 0, got ' + String(params.dropPct));
        }
        odiDrop = params.dropPct;
      }
    }
    var _odiOverridden = odiDrop !== DexKernel.K.ODI_DROP;
    var _cadRefusal = oxyCadenceRefusal(rows);
    if (_cadRefusal) throw new Error(_cadRefusal);
    rows = _oxyOneHz(rows);
    var _heldStepMs = /** @type {any} */ (rows).heldStepMs || null;
    var warmupTrim = trimSensorWarmup(rows); // FIRST — drop device warm-up/cool-down placeholder edge rows (OXYDEX-HR-ARTIFACT-RUNAWAY-FIX Fix 2)
    var artifactsCleaned = cleanArtifactHR(rows); // then clean HR before any analysis
    const pulseDoubled = nullDoubledPulse(rows); // the slower-ramped doubling the line above cannot see
    var date = rows.length ? fmtDate(rows[0].t) : 'Unknown';
    var t0Ms = rows.length ? rows[0].tMs : null; // CLOCK-UNIFY per-recording anchor
    /* THE TRIPWIRE RUNS ON EVERY NIGHT, not on suspicion — a step is only visible against the file's
       own interval distribution, and that distribution exists only here. The scan itself judges
       nothing about SpO₂; what it publishes is which windows no longer describe one continuous
       stretch of signal (owner ruling 2026-09-17). */
    /* §∅ OX-6 S2 — an SpO2 the sensor cannot produce becomes an absent reading HERE, before any
       consumer. `computeStats` alone was not enough: the desaturation detector and the gated nadir
       walk the rows themselves, so one `spo2: 0` still gave a nadir of 0 %. The CSV parser refuses the
       same cell, so a parsed night never reaches this branch. The row keeps its stamp: the second
       was recorded, and its reading was not. */
    var _oorSpo2In = 0;
    for (var _oi = 0; _oi < rows.length; _oi++) {
      var _ov = rows[_oi] ? rows[_oi].spo2 : null;
      if (_ov != null && isFinite(_ov) && (_ov < OX_SPO2_MIN || _ov > OX_SPO2_MAX)) {
        rows[_oi].spo2 = null;
        _oorSpo2In++;
      }
    }
    var _seamStamps = [];
    for (var _ssi = 0; _ssi < rows.length; _ssi++) _seamStamps.push(rows[_ssi] ? rows[_ssi].tMs : null);
    var _seamScan = seamScan(_seamStamps, { label: 'oxydex' });
    /* The seam scan above and the absent-reading pass read the WHOLE recording. From here `rows` is
       the settled span, and `_whole` is the recording, for the span facts and the 1 Hz series. */
    var _whole = rows,
      _settle = params != null && params.settle === true ? oxySettlePlan(rows, t0Ms) : null;
    if (_settle && _settle.applied) {
      rows = rows.slice(_settle.firstRow, _settle.endRow);
      /* The parser hangs its own facts on the array (the dropped-row ledger, the source flags), and
         `slice` copies the rows alone. */
      Object.keys(_whole).forEach(function (k) {
        if (!/^\d+$/.test(k)) /** @type {any} */ (rows)[k] = /** @type {any} */ (_whole)[k];
      });
    }
    var stats = computeStats(rows);
    /* The loop above nulled every such reading before `computeStats` ran, so the stats pass counted
       none of them and this count is the whole count. */
    if (_oorSpo2In > 0) stats.spo2OutOfRange = _oorSpo2In;
    stats.artifactHrCleaned = artifactsCleaned;
    var _thinnedStepMs = /** @type {any} */ (_whole).thinnedStepMs;
    if (_thinnedStepMs != null) stats.cadenceThinnedMs = _thinnedStepMs;
    if (_heldStepMs) stats.cadenceMs = _heldStepMs; // present only on a night whose rows were not one second apart
    if (pulseDoubled > 0) stats.artifactHrDoubled = pulseDoubled; // present only when it fired, like the trim counts below
    // EXPORT-INVARIANCE (OXYDEX-HR-ARTIFACT-RUNAWAY-FIX Fix 2): attach the trim counts ONLY when a trim
    // actually fired. `stats` is serialized WHOLESALE into the export (oxyBuildNightElement: stats:n.stats),
    // so an always-present `sensorWarmupTrimmed:0` would move EVERY night's export bytes — including the
    // committed provenance fixtures (20260612 / 20260624, both no-trim). Conditional assignment → zero
    // churn on any untrimmed night; buildFlags reads `>0`, correctly false when the field is absent.
    if (warmupTrim.head > 0) stats.sensorWarmupTrimmed = warmupTrim.head;
    if (warmupTrim.tail > 0) stats.sensorCooldownTrimmed = warmupTrim.tail;
    var rawSpikes = detectSpikes(rows);
    var spikes = filterArtifactSpikes(rawSpikes);
    stats.artifactSpikesRemoved = rawSpikes && spikes ? rawSpikes.length - spikes.length : null;
    /* How many of the rejected ones sat near a clock hour — the vendor-confirmed firmware signature.
       Reported, not acted on: a night where these two counts diverge is either a device whose artifact
       has moved off the hour, or a genuine arousal cluster, and both are worth a human noticing. */
    var clockAlignedRejected = 0;
    var judged = rawSpikes || [];
    for (var si = 0; si < judged.length; si++) if (judged[si].artifact && judged[si].clockAligned) clockAlignedRejected++;
    if (clockAlignedRejected > 0) stats.artifactSpikesClockAligned = clockAlignedRejected;
    var period = detectPeriodicity(spikes);
    var osc = detectOscillations(rows);
    // OXYDEX-NODE-EXPORT-ENVELOPE §2b: lift the per-episode PB onsets OFF n.osc (keeping its 5-key
    // display shape byte-identical in the export element) onto night_obj.oscEpisodes, where
    // oxyBuildGangliorEvents reads them to emit one periodic_breathing event per oscillation episode.
    var _oscEpisodes = osc && osc.episodes ? osc.episodes : [];
    if (osc) delete (/** @type {any} */ (osc).episodes);
    var tIdx = computeTIndex(rows);
    var hrv = computeHRV(rows);
    var spo2s = rows.map(function (r) {
      return r.spo2;
    });
    // DEX-EVENT-UNIFY-FOLLOWUPS-II §1 — PERF MEMOIZE: the trailing-p90 CEILING baseline is a pure
    // function of (spo2, WIN=300, pct=90), and EVERY desat consumer below uses those defaults, so each
    // detectDesatEvents call would otherwise re-walk the identical O(n·101) histogram. Compute it ONCE
    // and thread it as opts.blArr — bit-identical numbers (the array is deterministic), ~11 redundant
    // baseline walks collapse to 1. The per-consumer event scan stays local (cheap O(n); and the two
    // close modes mean there is no single shared event set — see detectDesatEvents §3). detectDesatEvents
    // falls back to computing blArr when absent, so every direct/test caller is unaffected.
    var blArr = computeCeilingBaselineArr(spo2s, 300, 90);
    // FINDING 1: pulse series for the ODI-3 artifact self-gate. ODI-4 is left UNGATED here — its
    // artifacts are subtracted below via desat.artifactCount — so ONLY the ODI-3 call receives it.
    var pulseSeries = rows.map(function (r) {
      return r.hr;
    });
    /* 🔴 ANALYZABLE HOURS ARE MEASURED HOURS. This passed `rows.length`, which agreed with the
       convention ("every rate divides by the measured count", `computeStats`) only BY ACCIDENT while
       parseCSV deleted absences — the published ODI-4 figures were measured-basis without anything
       saying so. Carrying absences made the accident visible, so the denominator is now explicit.
       `_measuredN` counts rows with a finite SpO₂ reading; the row count stays available as
       `stats.n` for duration and coverage. */
    var _measuredN = 0;
    for (var _mi = 0; _mi < rows.length; _mi++) if (rows[_mi].spo2 != null && isFinite(rows[_mi].spo2)) _measuredN++;
    /* ∅ OX-5 · the SpO2 run census rides beside the basis it does NOT change (see `_spo2RunCensus`).
       `_measuredN` above still counts every finite row, and the census only says how much of that
       basis stood on one unchanging value. */
    var _spo2Census = _spo2RunCensus(rows);
    var _looked = _oxyLookedSec(rows);
    // Written only when the rate hours hold seconds with no reading, so an unbroken night does not change.
    if (_looked.bridgedSec > 0) stats.odiBridgedSec = _looked.bridgedSec;
    /** @type {any} */
    var odi4 = detectODI(spo2s, odiDrop, _measuredN, blArr, null, _looked.sec);
    var odi3 = detectODI(spo2s, 3, _measuredN, blArr, pulseSeries, _looked.sec, _oxyFallSec(rows));
    /* The Lapat term: the same detector and the same ceiling, with no pulse series and so no gate. It keeps
       the one-sample close and the falls with no rise, because LAPAT_A2A_COEF comes from a fit on that
       count. Another count does not fit these coefficients (Magpie #29248, Tern #29255). */
    var odi3u = detectODI(spo2s, 3, _measuredN, blArr, null, _looked.sec, undefined, { closeRule: 'sample', twoSides: false });
    var hb = computeHypoxicBurden(rows);
    /* NO MOTION READING ANYWHERE ⇒ THE MOTION FAMILY IS ABSENT, NOT ZERO (DA-V §2.3 F15).
       The parse boundary now yields `null` for a device that wrote no Motion column at all. That is
       the SAME category as `_motionColumnStuck` — "this motion series cannot be trusted, so nothing
       derived from it may be published" — and it takes the SAME suppression path, which is why this
       fix needs no change at any of the ~20 downstream `motion > 0` / `motion === 0` sites. It is
       distinguished in the export by its own flag, because "the device has no accelerometer" and "the
       writer emitted a stuck column" are different facts a reader must be able to tell apart. */
    var _motionAbsent = !rows.some(function (r) {
      return r.motion != null && isFinite(r.motion);
    });
    var _motionStuck = _motionAbsent ? false : _motionColumnStuck(rows);
    var _motionUnusable = _motionAbsent || _motionStuck === true;
    /* ∅ the same shape for the HEART-RATE column, which the motion work never covered. Same
       granularity as `_motionAbsent`: the whole night's column carries no measured value. There is
       no HR twin of `_motionColumnStuck` yet, so this names absence alone and claims nothing about
       a stuck HR series. */
    var _hrAbsent = !rows.some(function (r) {
      return r.hr != null && isFinite(r.hr);
    });
    var motion = _motionUnusable ? null : computeMotionProfile(rows);
    var durationHr = /** @type {number} */ (stats.durationMin) / 60;
    var desat = computeDesaturationProfile(rows, tIdx, odi4, blArr, odiDrop);
    // OXIMETER SELF-GATE (Part A): exclude self-gated artifact desaturations from
    // the ODI-4 rate. The desat profile and the ODI counter share the same
    // inclusive bl-ODI_DROP entry, so each flagged artifact corresponds to one
    // ODI-4 event; subtract them so a probe-squeeze "67% cliff" never inflates ODI.
    // ∅ `(odi4.count || 0) - artifactCount` clamps a refused count to 0 and then re-rates it as
    // 0.0/hr, which is how a refusal became the most reassuring reading on the next line down.
    var _odi4CountUngated = odi4 && _has(odi4.count) ? odi4.count : null;
    if (odi4 && _has(odi4.count) && desat && desat.artifactCount) {
      odi4.count = Math.max(0, (odi4.count || 0) - desat.artifactCount);
      // §5 (DEEP-AUDIT-2026-07-14): re-rate on the SAME sample basis detectODI/computeODI1/nadir/crashRate
      // use (rows.length/3600), NOT the elapsed span (stats.durationMin/60). On a gappy night the two diverge
      // (dropped rows ⇒ rows.length < span), and mixing them made odi4.rate span-based while odi1Rate stayed
      // sample-based — so the surfaced ODI-4/hr and odi41ratio sat on incompatible clocks. Sample basis is the
      // clinically honest "per hour of analyzable recording" denominator, and the one every other ODI-family
      // site already uses. Inert on the current corpus (the O2Ring drops ~0 samples); a real finger-off or a
      // sparse-cadence oximeter would surface it. Gated by a committed gap+artifact synthetic twin.
      odi4.rate = +(odi4.count / Math.max(_looked.sec / 3600, 0.01)).toFixed(1);
      odi4.artifactExcluded = desat.artifactCount;
      /* ∅ (OX-3, Tern batch 168 F2) — THE UNGATED COUNT RIDES BESIDE THE GATED ONE. `odi4 0` with
         `artifactExcluded 12` and `odi4 0` over a night that held no desaturation are the same two
         numbers to every consumer that reads `count` alone, and the first one is a gate verdict
         about 12 real events. `countUngated` is what the detector found before the self-gate
         subtracted anything. It is written only inside this branch, which fires only when the gate
         excluded at least one event, so a night with no artifact exports neither key. */
      odi4.countUngated = _odi4CountUngated;
      odi4.artifactFastFall = leftOutCounts(desat.eventsAll).fast;
      // The rate with the events that the gate left out. A surface shows no green when its band is higher.
      odi4.rateUngated = _odi4CountUngated != null ? +(_odi4CountUngated / Math.max(_looked.sec / 3600, 0.01)).toFixed(1) : null;
    }
    // OXYDEX-NADIR-HONESTY (RUNAWAY-FIX-FOLLOWUPS §1/§2): route the HEADLINE nadir through the artifact
    // gate. computeStats' raw Math.min can be a single-second dropout or the opening settling ramp;
    // recompute minSpo2 excluding self-gated artifact desats + the opening ramp (computeGatedNadir).
    // Preserve the raw absolute min as minSpo2Raw ONLY when the gate changes it (conditional → byte-
    // identical export on the common case + the committed fixtures). SPO2_CRITICAL_DIP / buildImpression /
    // the minSpo2 card all read stats.minSpo2, so they become honest automatically.
    var _gatedNadir = computeGatedNadir(rows, desat, stats.minSpo2);
    if (_gatedNadir.min !== stats.minSpo2) {
      stats.minSpo2Raw = stats.minSpo2;
      stats.minSpo2 = _gatedNadir.min;
      stats.nadirArtifactExcluded = _gatedNadir.excluded;
    }
    /* B7 (Tern batch 56; Kestrel decision #11476) — NO SpO2 metric drops a motion-flagged sample: a moving
       body can still desaturate, so an exclusion would turn a measurement into absence. The overlap is
       published BESIDE T90, CT90 and the nadir as an annotation. */
    stats.motionOverlap = computeMotionOverlap(rows, stats.minSpo2, _motionAbsent ? 'motion-column-absent' : _motionStuck === true ? 'motion-column-stuck' : null);
    var hrProf = computeHRProfile(rows);
    var motSleep = computeMotionSleep(rows);
    /* MULTINIGHT-CORPUS-FINDINGS §3 — a motion column that is NEVER zero is a sensor/writer fault,
       not a night of continuous movement, and everything derived from it is meaningless rather than
       extreme. On 2026-07-16 and 07-17 the capture host wrote a Motion field pinned at ~19–27 for
       every sample of the night (every other night in the corpus is >= 98 % zero); OxyDex read
       `motion > 0` as movement and published `motionPct 100`, `sleepEff 0`, `arousalIndex 100`,
       `wasoPct 100` — a confident description of a night that did not happen — while every
       motion-GATED metric silently ran on an empty sample set.

       The response is the `_durBad`/`durationInflated` one directly above: surface the absence, do
       not publish a plausible wrong number. `computeHRV` already self-nulls here (it has no
       motion-free samples to work with), which is the behaviour the rest now matches.

       The whole NIGHT's motion family is dropped even though the fault is per-source, because a
       merged night carries no source provenance by the time it reaches here — and a motion series
       that is part fabrication cannot be partially trusted. See `_motionColumnStuck` for why the
       detector measures a contiguous run rather than the night's zero-fraction. */
    if (_motionUnusable) {
      motSleep = /** @type {any} */ (null);
      /* `motionPct` is the one motion number that survives — as an explicit null plus the reason,
         because a reader who sees the field absent must be able to tell "the sensor lied" from
         "this build predates the field". Conditional assignment (the EXPORT-INVARIANCE convention
         a few lines below) keeps every healthy night's export byte-identical. */
      stats.motionPct = /** @type {any} */ (null);
      // Name WHICH fault, or a reader cannot tell "this oximeter has no accelerometer" (nothing to
      // fix, the metric simply does not exist for this device) from "the writer emitted a stuck
      // column" (a capture-side fault worth chasing). Both suppress; only one is a bug.
      if (_motionAbsent) stats.motionColumnAbsent = true;
      else stats.motionColumnStuck = true;
    } else if (_motionStuck === null) {
      /* INDETERMINATE (DA-V §2.3 F23) — under a minute of samples, unbroken continuity carries no
         information either way, so the detector reached NO verdict. Publish the motion numbers (there
         is no evidence against them) but say that plainly, so a reader cannot read "not tested" as
         "tested clean". Conditional assignment, like the branch above, so every night that DID get a
         verdict keeps its export byte-identical. */
      stats.motionColumnStuckUnknown = true;
    }
    /* Name the absent HR column too, for the same reason the motion branch names WHICH fault it
       found: a reader who sees `intraNightNSI` null must be able to tell why it is null. Conditional
       assignment, so a night whose rows all carry HR exports byte-identically. */
    /* ∅ OX-5 · publish the census. The run length and its span annotate every night that reached a
       verdict, because a reader cannot judge an ODI rate or a T90 fraction without knowing how much
       of the measured basis held one value. `spo2ColumnStuck` names the FAULT, and it needs both
       lanes: a frozen optical front end freezes the pulse it drives, while a healthy sleeper holds
       one SpO2 value with a moving pulse (126 such stretches in the corpus, decision #12624).
       Conditional assignment on the two flags, so a night that reached a verdict and a night with no
       fault keep the shape they already had. */
    if (_spo2Census) {
      stats.spo2RunLongestSamples = _spo2Census.longestRunSamples;
      stats.spo2RunLongestSec = _spo2Census.longestRunSec;
      stats.spo2RunPulseFrozen = _spo2Census.pulseFrozenOverRun;
      stats.spo2RunPulseSamples = _spo2Census.pulseSamplesOverRun;
      if (_spo2Census.stuck) stats.spo2ColumnStuck = true;
    } else {
      /* Under a minute of measured samples the census reached NO verdict, and a reader must not read
         "not tested" as "tested clean" (the `motionColumnStuckUnknown` rule, DA-V §2.3 F23). */
      stats.spo2RunCensusUnknown = true;
    }
    if (_hrAbsent) stats.hrColumnAbsent = true;
    /* ORDERING IS LOAD-BEARING (DA-V §2.3, found while fixing F15 — it is a PRE-EXISTING leak in the
       `_motionStuck` path too, not something F15 introduced). `computeSleepStabilityScore` already
       does the right thing with an absent motion figure: its §3 branch nulls the motion subscore when
       `stats.motionPct == null` and renormalizes the remaining weight. But it used to be CALLED ~30
       lines ABOVE the block that nulls `stats.motionPct`, so it never saw the null and its own fix
       could not fire. Measured on the real 592-row stuck file: `stab.components.motion` = 0 (the worst
       possible score, from a column the code had just condemned as unreadable) where the comment three
       lines into that function says it must be null; on a Motion-less file it was 100 — a PERFECT
       stillness score from a device with no accelerometer. Computed here instead, after the verdict is
       known. `stab` has no other consumer before `buildFlags` below, so nothing else moves. */
    var stab = computeSleepStabilityScore(stats, hrv, osc, hb);
    var cross = computeCrossSignal(rows, osc, spikes, odi4, durationHr);
    var spo2Adv = computeSpO2Advanced(rows, blArr, odiDrop); // nadir events computed inline
    var hrAdv = computeHRAdvanced(rows, osc);
    var comp = computeComposite(rows, spikes, desat, cross, motSleep, durationHr);
    // v20: literature-validated metrics
    // §2.1/§2.2 — both score the ARTIFACT-GATED canonical desat set (`desat.events`), so the
    // self-gate exclusion already applied to ODI-4 above is inherited instead of re-derived.
    var sbii = computeSBII(rows, desat, durationHr, blArr, odiDrop);
    var pred3p = computePRED3p(rows, null, blArr);
    var desSev = computeDesSev(rows, blArr, desat, odiDrop);
    var ctPrec = computeCTprecise(rows);
    // v20.2: 15 new metrics
    var ct94 = computeCT94(rows);
    var slopes = computeDesatSlopes(rows, blArr, odiDrop);
    var pbMet = computePBmetrics(rows, osc);
    var sleepArch = computeSleepArch(rows);
    /* `wasoMin` is a MOTION metric wearing a sleep-architecture name — it counts `r.motion > 0` after
       sleep onset — so it inherits the same verdict (DA-V §2.3 F15). Without this it read a confident
       `0` ("no wake after sleep onset") off a device with no accelerometer, and the reader has no way
       to tell that from a genuinely unbroken night. Suppressed HERE rather than inside
       `computeSleepArch`, which takes only `rows` and cannot know the verdict; `solMin` and the
       ultradian figures are HR-derived and stay measured. */
    if (_motionUnusable && sleepArch) sleepArch.wasoMin = /** @type {any} */ (null);
    var odi1 = computeODI1(rows, blArr);
    /* ∅ THE NULL-NOT-ZERO FIX BELOW WAS APPLIED TO ONE OF FIVE INPUTS. `desSevRate` got it right,
       and said why; its four siblings on these lines kept defaulting an ABSENT index to 0, which
       `computeAHIestimates` and `computeMOS` then read as a measured zero. Both consumers are
       already built to refuse on null — `ahiODI4` returns null for a null ODI-4 and says
       "null * 1.1 is 0 … the most reassuring possible reading of a measurement that never
       happened" — so the guards existed and these four lines fed past them. */
    var odi4Rate = odi4 && odi4.rate != null ? odi4.rate : null;
    var odi3Rate = odi3 && odi3.rate != null ? odi3.rate : null;
    /* Propagate the refusal. `desSev.desSev` may now be null, and `0.6 * null` is 0 inside
       computeAHIestimates — which would silently drop the DesSev term and UNDER-estimate AHI,
       i.e. fail toward the reassuring answer, which is the bias this whole change exists to end. */
    var desSevRate = desSev ? desSev.desSev : null;
    var t95Pct = stats && stats.t95pct != null ? stats.t95pct : null;
    var ct90Sec = ctPrec && ctPrec.ct90s != null ? ctPrec.ct90s : null;
    var mos = computeMOS(odi4Rate, ct90Sec);
    var ahiEst = attachLapatA2a(computeAHIestimates(odi4Rate, odi3Rate, desSevRate, t95Pct), odi3u.rate, +(_looked.sec / 3600).toFixed(2));
    var flags = buildFlags(stats, spikes, period, osc, odi4, odi3, hrv, motion, stab, hrProf, cross, spo2Adv, comp, sbii, pred3p);
    // v20.3: 20 new metrics
    var extras = computeNightExtras(rows, stats, desat, odi1, odi4, hb);
    /* 🔴 §∅ (independent review 2026-10-11): `motionBursts` counts runs of `motion > 0`, and
       `null > 0` is FALSE — so a night whose export carries no accelerometer column at all walked the
       whole series, found no motion and published **0 bursts**. Zero bursts is not a blank: it reads
       as a still, undisturbed night, which is a clinical claim about a sensor the device did not have.
       WHY THIS ONE FIELD WAS LEFT BEHIND while `motSleep` and `motionPct` were handled: the
       `_motionUnusable` branch above runs BEFORE `computeNightExtras`, so `extras` did not exist yet
       and the branch had nothing to null. The fault flag is already set there
       (`motionColumnAbsent` / `motionColumnStuck`), so the reason travels with the null and a reader
       can still tell "this oximeter has no accelerometer" from "the writer emitted a stuck column".
       Conditional assignment, like its siblings: a healthy night's export stays byte-identical. */
    if (_motionUnusable && extras) extras.motionBursts = /** @type {any} */ (null);
    var rolling = computeRollingMetrics(rows, desat, comp, blArr, odiDrop);
    /* 🔴 §∅: `intraNightNSI` AVERAGES THREE COMPONENTS, one of them `min(1, segMot / 30)` over
       `r.motion > 0` — and `null > 0` is FALSE, so a night with no accelerometer scored as a night
       measured and found perfectly still. Measured on three nights identical but for the motion
       column: absent → [21], still → [21], moving → [54]. **An absent sensor was indistinguishable
       from a measured still night**, contributing a third of a published stability index.
       ⚠️ This is not a `0` in a field a reader could notice — it is a SILENT REWEIGHTING inside a
       composite, which is why no §∅ gate caught it: every field looked plausible.
       WHY NULL AND NOT A TWO-COMPONENT RENORMALISATION (owner's framing via the coordinator,
       2026-10-11): the owner's 2026-09-17 ruling lets reduced COVERAGE annotate, but that is fewer
       SAMPLES of the same quantity — not fewer COMPONENTS of it. A two-component NSI sharing a name
       with a three-component one is a silent identity change across nights, invisible to exactly the
       reader who compares the series. The Sleep Pressure Index (removed 2026-12-25, #25122 card 6) ruled the
       same way for the same reason ("not a renormalized bursts-only proxy"). The reason travels in the flag the
       `_motionUnusable` branch already set. Conditional, so a healthy night's export is unchanged. */
    if (_motionUnusable && rolling) rolling.intraNightNSI = /** @type {any} */ (null);
    /* 🔴 ∅ THE HR LEG OF THE SAME THREE-LEG AVERAGE, and the owner's ruling quoted above decides it
       identically. `oxydex-dsp.js:1879` builds `segHrSD` with `reduce((a, b) => a + b)` over the
       segment's heart rates, so with HR absent `segHrMean` and `segHrSD` are both 0, `hrSdNorm` is 0,
       and the divisor STAYS 3. An absent channel therefore contributed PERFECT stability to a
       published index. Measured on the real night `...20260503210952` at n=26998: `[41, 5, 9]` with
       HR against `[34, 2, 3]` with `hr` nulled in every row — every window moved, and no field said
       the heart rate was missing.
       WHY NULL AND NOT A TWO-LEG RENORMALISATION: the owner's framing in the comment above, applied
       to the other leg of this same array. Reduced COVERAGE annotates fewer SAMPLES of one quantity;
       this removes a COMPONENT of the index, so it refuses. The reason travels in
       `stats.hrColumnAbsent`. Conditional, so a healthy night's export is unchanged.
       NOT in scope, and logged rather than fixed: two further absence paths in that same loop read
       absence as a measurement — `null < 95` is TRUE, so an absent SpO2 sample counts as below 95,
       and `r.motion > 0` is FALSE for null, so an absent motion sample counts as stillness. Those
       are different inputs with their own harm. */
    if (_hrAbsent && rolling) rolling.intraNightNSI = /** @type {any} */ (null);
    var patScore = computePatternScores(pbMet, osc, cross, flags, odi4);
    // v20.4: 14 new metrics
    var dfa = _heldStepMs ? null : computeDFA(rows); // a sample-to-sample measure
    var fft = computeSpO2FFT(rows);
    var hrEnt = _heldStepMs ? null : computeHREntropy(rows); // a sample-to-sample measure
    var ssi = computeSympSurge(rows, spikes, cross, rolling, rows.length / 3600);
    var circHR = computeCircadianHR(rows);
    var spo2Ent = computeSpO2Entropy(rows);
    var hypLoad = computeHypoxicLoad(desat, odi3, rows.length / 3600, rows, blArr);
    var recIdx = computeRecoveryIndex(slopes);
    var breathI = computeBreathingIrregularity(desat, rows, blArr, odiDrop);
    var oxyCrash = computeOxyCrash(rows);
    var hrnDip = computeHRNoctDip(hrv, stats);
    var desatAsym = computeDesatAsymmetry(slopes);
    // ── v20.6 New Metrics A–O ──────────────────────────────────────
    var spo2Drift = computeSpO2Drift(rows);
    var odi2 = computeODI2(rows);
    var odiMeanBl = computeODIMeanBaseline(rows); // DXO-1: the mean-baseline criterion, beside the headline
    var spo2Over = computeSpO2Overshoot(rows, desat);
    var spo2Ac1 = computeSpO2Autocorr(rows);
    var hrFreq = _heldStepMs ? null : computeHRFreqBands(rows); // a sample-to-sample measure
    /* ── respRate is NOT PUBLISHED — it does not measure respiration rate ──────────────────────
       Owner decision 2026-09-15, on measurement. `computeRespRateProxy` infers a breathing rate from
       spectral content in 1 Hz heart rate. Validated against SHHS1's two independent inductance belts
       (THOR RES + ABDO RES) over 300 records, 201 of them control-clean — the belts agreeing with each
       other is what makes the disagreement attributable to the proxy:

         proxy median 9.10 brpm   ·   belt reference median 14.34 brpm   ·   bias -5.32
         Pearson r = 0.046 (Spearman 0.082)   ·   within 1 brpm of truth on 3.5 % of nights

       r = 0.05 is noise, and a constant cannot repair it: removing the median offset lifts agreement
       only to 33.8 %, because an estimator that does not track its target has nothing to calibrate.
       Corroborated on the home corpus independently — 117 trio nights, proxy median 10.9, range
       8.4-13.8, the same compressed low band against a sleeping-adult expectation of 12-16.

       So the published value is `null`: a number carrying no information is the fabricated zero one
       layer up (§∅), and the export is the cross-node currency where some future consumer could spend
       it. The null carries its reason, `proxy-uninformative` (owner ruling 2026-10-28, residue
       2026-09-20-oxydex-resprate-pair-is-owner-blocked), so a reader can tell "not published" from
       "the device could not measure it" in the export itself, not only in this comment.

       ⚠️ THIS IS OXYDEX'S PROXY ONLY. PulseDex's `respRate` is a DIFFERENT metric from real RR
       intervals via a Lomb-Scargle HF peak, it is gated by its own assertions, and NOTHING here
       applies to it. Same name, two nodes.

       `computeRespRateProxy` is deliberately KEPT and still exported: it is the subject of
       `tools/nsrr-resprate-validate.mjs`, which needs the real kernel to demonstrate the defect
       rather than a copy of its arithmetic — including that the kernel's 0.13-0.33 Hz scan makes its
       own `Fast (>20)` label unreachable, since 0.33 Hz is 19.8 brpm.
       Residue: 2026-09-15-proxy-resprate-uninformative. Instrument: tools/nsrr-resprate-validate.mjs */
    var respRate = respRateRetracted();
    var hrAsym = _heldStepMs ? null : computeHRAsymmetry(rows); // a sample-to-sample measure
    var hrQuart = computeHRQuartileTrend(rows);
    var spo2HRLag = computeSpO2HRLag(rows);
    var spkDecay = computeSpikeDecay(rows, spikes);
    var spkUnder = computeSpikeUndershoot(rows, spikes);
    var spkRise = computeSpikeRiseRate(spikes);
    var dataGaps = computeDataGaps(rows);
    var hrFlat = computeHRFlatlines(rows);
    var spo2Ceil = computeSpO2Ceiling(rows);
    // ── v20.7 New Metrics (18 functions) ──────────────────────────
    var odri = computeODRI(odi1, odi3);
    var spo2Pct = computeSpO2Percentiles(rows);
    var spo2PctReason = spo2Pct ? null : spo2PercentilesReason(rows);
    var spo2Shape = computeSpO2Shape(rows);
    var hrCV = computeHRCV(rows);
    var hypDose = computeHypoxicDose(rows);
    var t88t85 = computeT88T85(rows);
    var lcsp = computeLCSP(rows);
    var poincare = _heldStepMs ? null : computePoincareSD(rows); // a sample-to-sample measure
    var o2hrEff = computeO2HREfficiency(rows, desat);
    var condSpo2 = computeConditionalSpO2(rows);
    var nadirTrend = computeNadirTrend(desat);
    var iei = computeIEI(desat, rows);
    var recovCV = computeRecoverySlopeCV(desat);
    var hrNadirT = computeHRNadirTime(rows);
    var spo2NadirT = computeSpO2NadirTime(rows, desat);
    var rmssdArc = _heldStepMs ? null : computeRMSSDarc(rows); // a sample-to-sample measure
    var spk50Rec = computeSpike50PctRecovery(rows, spikes);
    var stageProxy = computeSleepStageProxy(rows);
    var vo2est = computeVO2maxEstimate(rows, hrv, dfa, hrNadirT, UP.age, _ui.ageGiven());
    var bpProj = null; // BP projection REMOVED 2026-06-21 (external-review WP-A) — cuffless BP from oximetry is indefensible
    var karv = computeKarvonenZones(rows, hrv, vo2est, odi4, hypDose, sleepArch, stageProxy, UP.age, null, _ui.ageGiven());
    /* §4.3 — the floor shortens what a metric reads, never what the device recorded. Every rate above
       divided by the settled span, and these facts describe the recording. `n` goes with
       `durationMin`: a consumer reads the sample interval as the one over the other. */
    if (_settle && _settle.applied) {
      var _wholeStats = computeStats(_whole);
      ['durationMin', 'clockNonMonotonic', 'durationInflated', 'start', 'end', 'startTs', 'n', 'nSpo2'].forEach(function (k) {
        /** @type {any} */ (stats)[k] = /** @type {any} */ (_wholeStats)[k];
      });
    }
    var night_obj = {
      date: date,
      t0Ms: t0Ms,
      // Where inside the night the oximeter was actually recording (INTEGRATOR-GAP-AWARE-OVERLAP
      // part 2). `dataGaps` above already found these holes and reported only a percentage; the
      // Integrator needs their POSITIONS to divide by recorded rather than envelope hours.
      // Null on a contiguous night, which keeps every clean export byte-identical.
      /* ∅ `sparse` and `discontinuous` are different claims, and the shared builder can only make
         the first. `DexExport.coverageFromSegments` labels every multi-segment record `kind:'sparse'`
         — correct for a dropout, wrong for a night whose CLOCK stepped, which is the distinction the
         2026-09-17 ruling turns on (reduced coverage annotates; a discontinuity is not one stretch of
         signal). `clockNonMonotonic` is the fact that separates them and it is an OxyDex stat, not
         something the spine module knows, so the relabel is applied HERE rather than in
         `dex-export.js` — which is inlined into all 8 bundles and would serialise a fleet-wide
         re-verification for a label change. Measured: nothing reads `coverage.kind` today, so this
         buys honesty in the export for a human reader, not behaviour. */
      coverage: _oxyLabelCoverage(oxyCoverage(_whole, t0Ms), stats),
      fname: fname,
      stats: stats,
      spikes: spikes,
      period: period,
      osc: osc,
      tIdx: tIdx,
      hrv: hrv,
      odi4: odi4,
      odi3: odi3,
      hb: hb,
      motion: motion,
      stab: stab,
      desat: desat,
      hrProf: hrProf,
      motSleep: motSleep,
      cross: cross,
      spo2Adv: spo2Adv,
      hrAdv: hrAdv,
      comp: comp,
      sbii: sbii,
      pred3p: pred3p,
      desSev: desSev,
      ctPrec: ctPrec,
      ct94: ct94,
      slopes: slopes,
      pbMet: pbMet,
      sleepArch: sleepArch,
      odi1: odi1,
      mos: mos,
      ahiEst: ahiEst,
      extras: extras,
      rolling: rolling,
      patScore: patScore,
      dfa: dfa,
      fft: fft,
      hrEnt: hrEnt,
      ssi: ssi,
      circHR: circHR,
      spo2Ent: spo2Ent,
      hypLoad: hypLoad,
      recIdx: recIdx,
      breathI: breathI,
      oxyCrash: oxyCrash,
      hrnDip: hrnDip,
      desatAsym: desatAsym,
      flags: flags,
      spo2Drift: spo2Drift,
      odi2: odi2,
      odiMeanBl: odiMeanBl,
      spo2Over: spo2Over,
      spo2Ac1: spo2Ac1,
      hrFreq: hrFreq,
      respRate: respRate,
      hrAsym: hrAsym,
      hrQuart: hrQuart,
      spo2HRLag: spo2HRLag,
      spkDecay: spkDecay,
      spkUnder: spkUnder,
      spkRise: spkRise,
      dataGaps: dataGaps,
      hrFlat: hrFlat,
      spo2Ceil: spo2Ceil,
      odri: odri,
      spo2Pct: spo2Pct,
      spo2PctReason: spo2PctReason,
      spo2Shape: spo2Shape,
      hrCV: hrCV,
      hypDose: hypDose,
      t88t85: t88t85,
      lcsp: lcsp,
      poincare: poincare,
      o2hrEff: o2hrEff,
      condSpo2: condSpo2,
      nadirTrend: nadirTrend,
      iei: iei,
      recovCV: recovCV,
      hrNadirT: hrNadirT,
      spo2NadirT: spo2NadirT,
      rmssdArc: rmssdArc,
      spk50Rec: spk50Rec,
      stageProxy: stageProxy,
      vo2est: vo2est,
      bpProj: bpProj,
      karv: karv
    };
    night_obj.oscEpisodes = _oscEpisodes;
    // INTEGRATOR-THREE-CORNERED-HAT §2/§1 — per-epoch cross-node feed (5-min HR + motion). Binned
    // from the SAME cleaned 1 Hz rows every metric reads, keyed on tMin from t0Ms (matches ECG/PPG's
    // node-relative grid). Feeds the Integrator HR-hat 3rd corner + a 2nd per-epoch motion series for
    // the correlated-TCH ρ (only PpgDex had one). Additive; empty when rows/t0Ms are absent.
    /* A node on its own opens the grid at its start floor, and a fusion run hands over one window for
       every leg (§4.2). */
    var _win = params != null && params.epochWindow && Number.isFinite(params.epochWindow.startMs) ? params.epochWindow : null;
    night_obj.epochGrid = {
      startMs: _win ? _win.startMs : _settle && _settle.applied ? _settle.computeStartMs : t0Ms,
      endMs: _win && Number.isFinite(_win.endMs) ? _win.endMs : null,
      source: _win ? 'common-window' : 'own-start'
    };
    night_obj.tchEpochs = oxyBuildEpochSeries(rows, t0Ms, night_obj.epochGrid);
    /* THE SCAN SHIPS WHETHER OR NOT IT FOUND ANYTHING (§∅). A reader cannot tell "scanned, clean"
       from "no tripwire here" unless the clean case says so, so the summary is unconditional and
       moves every night's export bytes once — the detail lists are conditional, as `clockResyncs`
       already is in ECGDex. */
    night_obj.clockSeamScan = seamSummary(_seamScan);
    // SIGNAL-QUALITY-TABLE-2026-11-14 §7 — read by `oxySignalQuality` alone, so no light export carries it.
    night_obj.sqCensus = oxySqCensus(_whole);
    /* THE DROP COUNT TRAVELS THE SAME WAY, for the same reason: a night that lost rows published the
       same shape as a night that lost none (row `2026-11-25-three-parsers-drop-rows-without-a-count`).
       `parseCSV` rides the count on the array it returns, and `rows` here IS that array, so the count
       reaches the night without a second parse. A night built from an already-parsed array carries
       no count, and `null` says so. */
    night_obj.rowsDropped = /** @type {any} */ (rows).rowsDropped || null;
    // Clock Contract §1 — the zone offset of the stamps, from the same array. 0 is UTC, so no `||` here.
    night_obj.offsetMin = /** @type {any} */ (rows).offsetMin != null ? /** @type {any} */ (rows).offsetMin : null;
    /* OXS-1 F1 — A NIGHT CUT OUT OF A LONGER FILE SAYS SO, with the reason its session starts and the
       days the roll moved it. The field is conditional, so a one-session file's bytes do not move. */
    var _sessSplit = /** @type {any} */ (rows).sessionSplit;
    if (_sessSplit) night_obj.sessionSplit = _sessSplit;
    /* AN EPOCH SPLIT BY A SEAM IS NOT A FIVE-MINUTE WINDOW (owner ruling 2026-09-17: a discontinuity
       refuses, reduced coverage annotates). It publishes NO value and is listed with its reason
       instead: a null `hr` here would be read as "the device reported nothing", which is the
       absence this ruling exists to keep apart, and a nulled field inside the series would reach
       `medianOf` in every consumer that averages it. A dropout keeps its epoch untouched. */
    var _seamRefusals = [];
    if (_seamScan.ok && _seamScan.seams.length) {
      night_obj.clockSeams = _seamScan.seams;
      if (Array.isArray(night_obj.tchEpochs) && night_obj.tchEpochs.length && t0Ms != null) {
        var _keptEpochs = [];
        for (var _eI = 0; _eI < night_obj.tchEpochs.length; _eI++) {
          var _ep = night_obj.tchEpochs[_eI];
          var _epStart = _ep.tMs;
          var _epV = seamWindowVerdict(_seamScan, _epStart, _epStart + 300000);
          if (_epV.continuous === false) {
            _seamRefusals.push({ series: 'tchEpochs', tMin: _ep.tMin, reason: 'clock-seam', seams: _epV.seams.length });
            continue;
          }
          _keptEpochs.push(_ep);
        }
        night_obj.tchEpochs = _keptEpochs;
      }
    }
    if (_seamRefusals.length) night_obj.clockSeamRefusals = _seamRefusals;
    // The oximeter's primary signal at its recorded rate — see oxyBuildSpo2Series. Additive; null
    // when rows/t0Ms are absent, so a consumer can distinguish "no field" from "no usable SpO2".
    night_obj.spo2Series = oxyBuildSpo2Series(_whole, t0Ms, 'spo2');
    /* THE THIRD CORNER'S HR, AT THE RATE IT WAS RECORDED (TRIO-ARTIFACT-GATE — the `ms;hr;c` corpus).
       The node exported pulse rate ONLY as 5-min `tchEpochs[].hr` medians — ~300 samples folded into
       one number. Measured on the committed trio corpus: 0 of 40 OxyDex exports carried any HR
       timeseries, so the per-second three-cornered hat the σ-papers publish could not be re-fit from
       committed data AT ALL, at any N — the O2Ring corner simply was not in the file. That is a
       harder blocker than a missing confidence channel, and it was invisible because the epoch hat
       runs fine and produces plausible numbers from the same exports.
       Same 1 Hz uniform grid + explicit holes as spo2Series, from the same rows. */
    night_obj.hrSeries = oxyBuildSpo2Series(_whole, t0Ms, 'hr');
    /* This node withheld these samples; the ring did report them. Present only when it happened. */
    const _withheld = oxyWithheldSpans(_whole);
    if (_withheld.length) night_obj.hrWithheld = _withheld;
    // Asleep/Awake per 30-s epoch — see computeSleepWake. Additive; null under 1 h or without stamps.
    /* ∅ WAKE NEEDS MOTION, SO A NIGHT WITH NO USABLE MOTION COLUMN HAD NO WAKE TEST. Every epoch with a
       pulse then read Asleep: a made-up 7 h night gave 420 min asleep and 0 awake with the column
       absent, and 0 asleep with a stuck column (Plover #25019, Tern #25055). The night refuses with the
       fault named, the same two names `stats` carries. Conditional, so a healthy night's export is
       unchanged. */
    if (_motionUnusable) {
      night_obj.sleepWake = null;
      night_obj.sleepWakeReason = _motionAbsent ? 'motion-column-absent' : 'motion-column-stuck';
    } else night_obj.sleepWake = computeSleepWake(rows, t0Ms);
    /* MEASUREMENT-PROVENANCE-ROADMAP §3 — the END of the measured window, from the last stamped row
       (`stats.durationMin` is rounded to 0.1 min and would put the window edge up to 6 s off the
       signal). Internal to the night object; the export reaches it only through the measurement block. */
    night_obj.tEndMs = null;
    for (var _te = rows.length - 1; _te >= 0; _te--) {
      if (rows[_te] && rows[_te].tMs != null && isFinite(rows[_te].tMs)) {
        night_obj.tEndMs = rows[_te].tMs;
        break;
      }
    }
    night_obj.summary = computeSmartSummary(night_obj);
    /* ∅ the cross-night trend drops an absent value, and it could not say why (board #25452 O2). Written only
       when a value is absent, so a night with all seven keeps its export bytes. */
    var _absent = oxyAbsentReasons(night_obj);
    if (_absent) night_obj.absentReasons = _absent;
    /* THE CRITERION TRAVELS WITH THE NUMBER — but only when it is not the shipped one. `stats` and this
       object are serialized WHOLESALE into the export, so an always-present `odiCriterion` would move
       EVERY night's export bytes, including the committed provenance fixtures (the same reason
       `sensorWarmupTrimmed` is attached conditionally, a few hundred lines up). Absent therefore means
       "the frozen kernel constant", which is what every export in the corpus already means; present means
       a reader must not compare this night's ODI with a default-criterion one. */
    if (_odiOverridden) night_obj.odiCriterion = { dropPct: odiDrop, kernelDefault: DexKernel.K.ODI_DROP };
    // EXPORT-IDENTITY §2.1 / -FOLLOWUPS-II §1: deterministic, identity-free recording handle.
    // processNight is the ONE site BOTH the app (exportJSON→allNights→oxyBuildNightElement) AND
    // the headless OxyDex.compute path reach, so the id is single-sourced and can't drift between
    // them. Folds the per-second SpO2 sample array + the floating t0Ms via the CORE
    // SignalFrame.computeContentId (signal-frame.js is bundled into OxyDex); identity-free (no
    // name/serial folded), viewer-TZ-independent (numeric t0Ms), null when SignalFrame absent.
    night_obj.contentId =
      typeof SignalFrame !== 'undefined' && SignalFrame && SignalFrame.computeContentId
        ? SignalFrame.computeContentId({
            signalType: 'spo2',
            kind: 'samples',
            samples: _whole.map(function (r) {
              return r.spo2;
            }),
            t0Ms: t0Ms != null ? t0Ms : null,
            usable: true
          })
        : null;
    _oxyRecordedMin(night_obj);
    if (_settle) {
      night_obj.settle = _settle;
      if (_settle.applied) _oxyShiftEventRows([desat && desat.events, desat && desat.eventsAll, _oscEpisodes], _settle.firstRow);
    }
    return night_obj;
  }

  /* OX-6 S3 — `durationMin` is the ENVELOPE, first stamp to last. A 3 h hole in an 8 h wall printed
     `Sleep 8h00m`. `recordedMin` is the time the segments of `coverage` hold. It is written only when
     the night has a coverage block, so a contiguous night's stats are byte-identical. It does not
     need `durationMin`: an inflated envelope is refused, and the recorded time is still measured. */
  function _oxyRecordedMin(night) {
    var cov = night && night.coverage,
      st = night && night.stats;
    if (!cov || !st || typeof cov.recordedSec !== 'number' || !isFinite(cov.recordedSec)) return;
    st.recordedMin = +(cov.recordedSec / 60).toFixed(1);
  }

  /* The lowest and the highest value of a list with the length of a whole recording. `Math.min.apply`
     puts each value on the call stack and throws a RangeError near 130,000 of them. */
  function minOf(a) {
    var m = Infinity;
    for (var i = 0; i < a.length; i++) m = Math.min(m, a[i]);
    return m;
  }
  function maxOf(a) {
    var m = -Infinity;
    for (var i = 0; i < a.length; i++) m = Math.max(m, a[i]);
    return m;
  }

  function computeStats(rows) {
    /* §∅ — STATISTICS ARE COMPUTED OVER MEASURED SAMPLES, NEVER OVER ABSENT ONES. These arrays used to
       carry every row's value including `null`, and three things happened to a null downstream: `avg`
       summed it as 0 and divided by ALL rows (a night with 20 % dropouts under-read its mean SpO2 by
       20 %); `v < 95` is TRUE for null, so every absent second counted as a desaturated one and T95/T90
       were inflated by the dropout fraction; and `Math.min/max.apply` read it as 0. `parseCSV` drops
       invalid rows — but since 2026-10-11 it CARRIES the device's `'- -'` no-reading rows as null, so the
       O2Ring CSV path reaches this block with nulls too; the NSRR adapter (`to1Hz` →
       null), the self-ingest path and any SignalFrame do, and the SHHS lane's published T90 came
       through this block. Residue 2026-09-13-oxydex-stats-block-absence-to-number, primary-builder half.
       `spo2`/`hr` are now the MEASURED samples; `n` stays the row count for the duration/coverage
       arithmetic below, and every rate below divides by the measured count, reporting null when there
       is none — same rule as `meanPi` a few lines down, which was written this way from the start. */
    var spo2 = [],
      hr = [],
      _oorSpo2 = 0,
      _oorHr = 0;
    for (var _r = 0; _r < rows.length; _r++) {
      var _sv = rows[_r].spo2,
        _hv = rows[_r].hr;
      /* §∅ OX-6 S2 — the rows path holds the CSV parser's own range. `parseCSV` refuses a cell outside
         50–100 % (SpO2) or 20–250 bpm (HR) as `outOfRange`; this loop admitted any finite number, so one
         row with `spo2: 0` gave `minSpo2 0` and a critical-dip impulse. A value the sensor cannot
         produce is an absent reading on both ingest paths. The count travels, and it is written only
         when something was refused, so a clean night's stats are byte-identical. */
      if (_sv != null && isFinite(_sv)) {
        if (_sv < OX_SPO2_MIN || _sv > OX_SPO2_MAX) _oorSpo2++;
        else spo2.push(_sv);
      }
      if (_hv != null && isFinite(_hv)) {
        if (_hv < PULSE_PLAUSIBLE_MIN || _hv > PULSE_PLAUSIBLE_MAX) _oorHr++;
        else hr.push(_hv);
      }
    }
    var n = rows.length;
    var mSpo2 = spo2.length ? avg(spo2) : NaN,
      mHr = hr.length ? avg(hr) : NaN;
    // Perfusion index (OXYDEX-PULSE-RESOURCING §4 Phase 1) — mean over the frames that actually
    // carry a reading. `r.pi` is null on the ViHealth CSV path (no column) and on the ring's
    // no-perfusion sentinel, so a night with no PI data yields meanPi = null, not a fabricated 0.
    var _piVals = [];
    for (var _pi = 0; _pi < rows.length; _pi++) if (rows[_pi].pi != null && isFinite(rows[_pi].pi)) _piVals.push(rows[_pi].pi);
    var meanPi = _piVals.length ? +avg(_piVals).toFixed(2) : null;
    // Monotonicity is now ENFORCED, not assumed: parseCSV locks the file's date order (Clock Contract
    // §3), so rows cannot run backward. If one still does, that is a clock failure — surface it as an
    // absent duration, never as a negative number that would silently divide the ODI/burden denominators.
    var rawDurMs = rows[n - 1].tMs - rows[0].tMs;
    /* §F1.4 — the guard was one-SIDED: `!(rawDurMs >= 0)` catches a NEGATIVE span and lets an INFLATED
       one pass as a real number. That is how a 120-minute night reported 1560 minutes with
       `clockNonMonotonic` still false. §1.2's roll fix removed the CAUSE; this closes the GUARD, because
       defence-in-depth is the point of a guard — any future clock disorder that inflates a span should
       be visible rather than surfaced as a duration.
       The bound comes from the data, not a constant: with n rows at the observed median cadence, the
       span cannot honestly exceed n × cadence by much. 1.5× is deliberately generous (real recordings
       carry genuine gaps), so this fires only on the multiple-of-24 h shape a rolled date produces. */
    var _cad = null;
    if (n > 8) {
      var _d = [];
      for (var _i = 1; _i < n; _i++) {
        var _dt = rows[_i].t - rows[_i - 1].t;
        if (_dt > 0) _d.push(_dt);
      }
      if (_d.length > 4) {
        _d.sort(function (a, b) {
          return a - b;
        });
        _cad = _d[_d.length >> 1];
      }
    }
    var _durInflated = _cad != null && rawDurMs > 1.5 * n * _cad + 3600000;
    var _durBad = !(rawDurMs >= 0) || _durInflated;
    return {
      durationMin: _durBad ? null : +(rawDurMs / 60000).toFixed(1),
      /* OX-6 S3 — `clockNonMonotonic` is the NEGATIVE span only. It took `_durBad`, so an inflated span
         on a clock that runs forward also read non-monotonic, and `_oxyLabelCoverage` then called the
         night `discontinuous`. A long hole is reduced coverage (ruling 2026-09-17): it annotates. */
      clockNonMonotonic: !(rawDurMs >= 0) || undefined,
      // §F1.4 — distinguish the two failures: a span that ran BACKWARDS vs one inflated far past what
      // the row count and cadence can support. Both null the duration; only one is non-monotonic.
      durationInflated: _durInflated || undefined,
      spo2OutOfRange: _oorSpo2 || undefined,
      hrOutOfRange: _oorHr || undefined,
      start: fmtTime(rows[0].t),
      end: fmtTime(rows[n - 1].t),
      /* §∅ — the PRIMARY builder's half of residue 2026-09-13-oxydex-stats-block-absence-to-number.
         #2538 converted the self-ingest copies of these eight and fixed the render; this block still
         reported a night with no valid SpO2 as mean 0 / min 0 / max 0 and no valid HR likewise — a
         fabricated reading from the MAIN path, reached by every real file, not only re-ingested exports.
         Same `null` form as `durationMin` above: absence is visible, a genuine 0 survives, and every
         consumer already guards `!= null` (render since #2538; integrator carries `durationMin` null the
         same way; oxydex-cross, nsrr-adapter and signal-orchestrate read through `? … : null`). */
      meanSpo2: isFinite(mSpo2) ? +mSpo2.toFixed(1) : null,
      minSpo2: spo2.length ? minOf(spo2) : null,
      maxSpo2: spo2.length ? maxOf(spo2) : null,
      spo2Std: spo2.length > 1 ? +stdDev(spo2).toFixed(2) : null, // §∅: a spread needs two measured samples
      /* T95/T90 over MEASURED seconds: numerator and denominator are both the measured set, so a
         dropout is neither a desaturated second (the old `null < 95`) nor a normal one. */
      t95pct:
        spo2.length > 0
          ? +(
              (spo2.filter(function (v) {
                return v < 95;
              }).length /
                spo2.length) *
              100
            ).toFixed(1)
          : null,
      t90pct:
        spo2.length > 0
          ? +(
              (spo2.filter(function (v) {
                return v < 90;
              }).length /
                spo2.length) *
              100
            ).toFixed(1)
          : null,
      /* OX-7 S2 — the denominator of `t95pct` and `t90pct`, published beside them. Both are shares
         of the measured seconds, and 0 % of three seconds is not 0 % of a night. A count of rows
         that carry an SpO2, at the ring's one row per second; a night with none reports 0. */
      spo2MeasuredSec: spo2.length,
      meanHr: isFinite(mHr) ? +mHr.toFixed(1) : null,
      minHr: hr.length ? minOf(hr) : null,
      maxHr: hr.length ? maxOf(hr) : null,
      // §4 Phase 1: mean perfusion index (%), or null when the input carried no PI (ViHealth CSV).
      // A NULL metric is honest absence — never coerced to 0, which would read as zero perfusion.
      meanPi: meanPi,
      piFrames: _piVals.length,
      // ∅ the denominator is the rows whose motion was READ: an unread row is neither still nor moving, and
      // counting it in `n` understated the moving share. With none read there is no share at all.
      motionPct: (function () {
        var read = rows.filter(function (r) {
          return r.motion != null && isFinite(r.motion);
        });
        return read.length
          ? +(
              (read.filter(function (r) {
                return r.motion > 0;
              }).length /
                read.length) *
              100
            ).toFixed(1)
          : null;
      })(),
      n: n,
      /* NEW FIELD, not a changed one (back-compatible per §🧪): `n` remains the ROW count for the
         duration and coverage arithmetic, and `nSpo2` is the MEASURED count — the denominator this
         file's own convention already names ("every rate below divides by the measured count").
         Before 2026-10-11 the two were equal on the O2Ring CSV path BY ACCIDENT, because parseCSV
         deleted every absent row; carrying absences made the difference real and therefore nameable. */
      nSpo2: spo2.length,
      startTs: rows.length ? rows[0].tMs : null
    };
  }

  /* §∅ — THE SAME DEFECT `computeStats` ALREADY FIXED, IN THE FUNCTION NEXT DOOR. Its comment says
     it outright: "`v < 95` is TRUE for null, so every absent second counted as a desaturated one and
     T95/T90 were inflated by the dropout fraction" (residue 2026-09-13-oxydex-stats-block-absence-to-
     number). That pass repaired the stats block and did not reach here — so this function, computing
     the SAME class of metric over the SAME rows, still counted an absent second as below EVERY
     threshold at once (`null < 80` is true), and fed the inflated `secs` into
     `computeDesaturationProfile`'s weighted AUC as well.
     Nulls do reach here: `parseCSV` drops invalid rows so the O2Ring CSV path carries none, but the
     NSRR adapter (`to1Hz` → null), the self-ingest path and any SignalFrame do — and the SHHS lane's
     published T90 came through this family.
     Reduced coverage ANNOTATES (§∅ 2026-09-17): the rate is over the MEASURED seconds and `measured`
     is published beside it, so a reader can see the denominator. Nothing measured ⇒ null, never 0. */
  function computeTIndex(rows) {
    var spo2 = [];
    for (var _i = 0; _i < rows.length; _i++) {
      var _v = rows[_i].spo2;
      if (_v != null && isFinite(_v)) spo2.push(_v);
    }
    var n = spo2.length,
      out = {};
    [95, 94, 93, 92, 91, 90, 89, 88, 85, 80].forEach(function (t) {
      var s = spo2.filter(function (v) {
        return v < t;
      }).length;
      out[t] = { secs: s, pct: n > 0 ? +((s / n) * 100).toFixed(2) : null, measured: n };
    });
    return out;
  }

  // ═══════════════════════════════════════════
  // HRV  (1Hz proxy metrics)
  // ═══════════════════════════════════════════
  // Note: true HRV requires IBI at ms precision. At 1Hz, these are directional
  // proxies only — valid for night-to-night relative comparison, not clinical HRV norms.
  /* ∅ A PAIR ACROSS A REMOVED STRETCH IS NOT A SUCCESSIVE PAIR (owner ruling 2026-09-17; Muse lane S).
     The HRV filters drop motion rows, device-artifact rows and rows that carry no heart rate. Each pair
     of survivors is then NEIGHBOURING IN THE FILTERED ARRAY while minutes of real time can sit between
     them, and a successive-difference metric (pNN3, RMSSD) read that step as one sample of beat-to-beat
     change. A gap in the stamps does the same thing with no filter at all. So a pair qualifies on the
     ROW STREAM, not on the filtered array: the two rows must be neighbours in `rows`, and they must sit
     within `_HR_PAIR_CAP_MULT` of the stream's own median cadence. The qualifying-pair count is the
     POPULATION of every successive-difference metric, so a caller publishes it beside the value, and a
     night with no qualifying pair answers null. Measured over the 42 distinct O2Ring nights of the
     corpus: the RMSSD main shipped was 1.001 to 1.459 times the adjacent-pair RMSSD, median 1.010. */
  var _HR_PAIR_CAP_MULT = 1.5;
  function _hrCadenceMs(rows) {
    var n = rows ? rows.length : 0,
      steps = [],
      i,
      dt;
    for (i = 1; i < n; i++) {
      dt = _rowTMs(rows[i]) - _rowTMs(rows[i - 1]);
      if (isFinite(dt) && dt > 0) steps.push(dt);
    }
    if (!steps.length) return null; // ∅ no usable stamps: the row order is all the adjacency there is
    steps.sort(function (a, b) {
      return a - b;
    });
    return steps[steps.length >> 1];
  }
  /* The successive-difference population of a filtered series. `idx[k]` is the index of `clean[k]` in
     the ROW stream; the rows themselves are never tagged, because a row object travels into an export.
     `cadenceMs` null means the stream carried no usable stamps, and then row adjacency is the whole
     test — it still answers the filter's splices, which is what the ruling asks. */
  function _hrSuccessivePairs(clean, idx, cadenceMs, nn3Bpm) {
    var pairs = 0,
      sumSq = 0,
      sum = 0,
      nn3 = 0,
      cap = cadenceMs == null ? null : _HR_PAIR_CAP_MULT * cadenceMs,
      i,
      dt,
      d;
    for (i = 1; i < clean.length; i++) {
      if (idx[i] !== idx[i - 1] + 1) continue;
      if (cap != null) {
        dt = _rowTMs(clean[i]) - _rowTMs(clean[i - 1]);
        if (!isFinite(dt) || dt <= 0 || dt > cap) continue;
      }
      d = clean[i].hr - clean[i - 1].hr;
      pairs++;
      sum += d;
      sumSq += d * d;
      if (nn3Bpm != null && Math.abs(d) >= nn3Bpm) nn3++;
    }
    return { pairs: pairs, sumSq: sumSq, sum: sum, nn3: nn3 };
  }
  /* The filtered series and the stream indices of its members, as two arrays of the same length. */
  function _hrCleanWithIdx(rows, pred) {
    var clean = [],
      idx = [],
      i;
    for (i = 0; i < rows.length; i++)
      if (pred(rows[i])) {
        clean.push(rows[i]);
        idx.push(i);
      }
    return { clean: clean, idx: idx };
  }

  /* A held reading makes a zero difference that nobody measured, so a held night has no successive pair. */
  function _hrPairsOf(rows, clean, idx, nn3Bpm) {
    if (rows.heldStepMs) return { pairs: 0, nn3: 0, sum: 0, sumSq: 0 };
    return _hrSuccessivePairs(clean, idx, _hrCadenceMs(rows), nn3Bpm);
  }
  function computeHRV(rows) {
    // Exclude motion and device-artifact samples for cleaner signal
    // ∅ a still, artifact-free row with NO heart rate is not a heart-rate sample: computeStats already guards HR
    // validity, and the SignalFrame / rows-array paths carry `hr: null` through, which stdDev and the sort read as 0
    var _ci = _hrCleanWithIdx(rows, function (r) {
      return r.motion === 0 && !r.hrArtifact && r.hr != null && isFinite(r.hr);
    });
    var clean = _ci.clean;
    var n = clean.length;
    if (n < 120) return null;
    // ∅ the successive-difference population: pairs the ROW STREAM holds one cadence apart (see above)
    var _ss = _hrPairsOf(rows, clean, _ci.idx, 3);

    var hrs = clean.map(function (r) {
      return r.hr;
    });
    var spo2 = clean.map(function (r) {
      return r.spo2;
    });

    // 1. SDNN-proxy: SD of all motion-free HR values
    var hrSdnn = +stdDev(hrs).toFixed(2);

    // 2. pNN3-equiv: % consecutive HR pairs with |ΔHR| ≥ 3 BPM
    //    At sleep HR ~53 bpm, 3 bpm ≈ 50 ms RR difference (analogous to pNN50).
    //    1Hz quantization compresses true HF-HRV — use as relative indicator only.
    /* ∅ The denominator is the qualifying-pair count, never n − 1: a pair whose neighbour the filter
       removed, or which straddles a gap in the stamps, is not a successive pair. No qualifying pair at
       all leaves the share unmeasured, so it is null. */
    var pnn3 = _ss.pairs ? +((_ss.nn3 / _ss.pairs) * 100).toFixed(1) : null;

    // 3. HR floor: 5th percentile (robust vs. single-sample outliers in minHr)
    var sorted = hrs.slice().sort(function (a, b) {
      return a - b;
    });
    var hrFloor = sorted[Math.floor(sorted.length * 0.05)];

    // 4. HR slope: linear regression of HR over recording (BPM/hr)
    //    Negative = HR falling across the night (healthy parasympathetic recovery).
    //    Positive = rising HR pattern (stress, fragmented sleep, REM rebound).
    var t0 = clean[0].t.getTime();
    var sumX = 0,
      sumY = 0,
      sumXY = 0,
      sumX2 = 0;
    for (var i = 0; i < n; i++) {
      var x = (clean[i].t.getTime() - t0) / 3600000;
      var y = clean[i].hr;
      sumX += x;
      sumY += y;
      sumXY += x * y;
      sumX2 += x * x;
    }
    var denom = n * sumX2 - sumX * sumX;
    var hrSlope = denom ? +((n * sumXY - sumX * sumY) / denom).toFixed(2) : 0;

    // 5. RSA proxy: mean SpO2 SD across 30-second non-overlapping windows
    //    SpO2 oscillates slightly with each breath (~0.15–0.4 Hz); SD in short windows
    //    reflects respiratory modulation of oxygenation — indirect HF-HRV proxy.
    var WIN = 30;
    var rsaWins = [];
    /* ∅ the clean filter above reads heart rate only, so `spo2` can hold an absent second, and
       `stdDev` sums it as 0 % over the full window length. The window SD reads the measured seconds
       (`_sdPresent`); a window with fewer than two of them has no spread to report and is skipped. */
    for (var i = 0; i + WIN <= n; i += WIN) {
      var _rsaWin = spo2.slice(i, i + WIN);
      if (_countPresent(_rsaWin) < 2) continue;
      var _rsaSd = _sdPresent(_rsaWin);
      if (_rsaSd != null) rsaWins.push(_rsaSd);
    }
    var rsaProxy = rsaWins.length
      ? +(
          rsaWins.reduce(function (a, b) {
            return a + b;
          }, 0) / rsaWins.length
        ).toFixed(3)
      : null;

    // hrSdnnProxy = SD of 1Hz HR values (BPM). NOT RR-interval SDNN. Use for relative night-to-night trending only.
    // RMSSD-proxy (1Hz, bpm): sqrt(mean squared successive HR differences)
    // NOTE: 1Hz quantization gives ~0.4-0.9 bpm; multiply by ~21 to approximate ms at HR≈53
    // ∅ same population as pNN3 above, and a night with no qualifying pair publishes null, never 0
    var rmssd = _ss.pairs ? +Math.sqrt(_ss.sumSq / _ss.pairs).toFixed(2) : null;
    /* MET-6 — SDSD-proxy (1Hz, bpm): the sample standard deviation of the same successive differences.
       Pulse-rate variability, NOT RR-interval HRV. A standard deviation needs two pairs, so one pair
       answers null with `one-successive-pair` and none with `no-successive-pair`. */
    var _sdVar = _ss.pairs >= 2 ? (_ss.sumSq - (_ss.sum * _ss.sum) / _ss.pairs) / (_ss.pairs - 1) : null;
    var sdsd = _sdVar == null ? null : +Math.sqrt(Math.max(0, _sdVar)).toFixed(2);
    var sdsdReason = sdsd != null ? null : rows.heldStepMs ? 'cadence-not-1hz' : _ss.pairs === 1 ? 'one-successive-pair' : 'no-successive-pair';
    // maxHr: highest clean still HR (used by VO2max as floor check)
    var maxHr = hrs.length ? maxOf(hrs) : 0;
    // `hrPairs` is the population of pnn3 and rmssd; `n` is the population of every other field here
    return {
      hrSdnnProxy: hrSdnn,
      hrSdnn: hrSdnn,
      pnn3: pnn3,
      hrFloor: hrFloor,
      hrSlope: hrSlope,
      rsaProxy: rsaProxy,
      rmssd: rmssd,
      sdsd: sdsd,
      sdsdReason: sdsdReason,
      maxHr: maxHr,
      n: n,
      hrPairs: _ss.pairs
    };
  }

  // ═══════════════════════════════════════════════════════════════
  // detectDesatEvents — THE single desaturation-event primitive (DEX-EVENT-UNIFY Task A)
  // ═══════════════════════════════════════════════════════════════
  // One ceiling-baseline walk → a reusable, rich event list. Every desaturation consumer
  // (ODI, slopes, hypoxic load, breathing-irregularity, post-dip HR, WtDSI/nadir bins)
  // derives from THIS so they all score the SAME events against the SAME baseline, instead
  // of each re-running a private trailing-MEAN loop that silently disagreed with the headline
  // ODI. Baseline is the v22.36 trailing p90 CEILING (computeCeilingBaselineArr) — NOT the
  // trailing MEAN — so every consumer inherits the ceiling fix (severe-OSA dips sit in the
  // lower tail and can't drag the threshold down). See DEX-EVENT-UNIFY-AND-CSV-BRIEF.md §2.
  //
  //   opts.dropPct  enter when spo2 <= baseline − dropPct   (default K.ODI_DROP = 4;
  //                 pass 3 for the ODI-3 / hypoxic-load set, 1 for ODI-1)
  //   opts.exitPct  if set, SIMPLE re-rise close when spo2 > baseline − exitPct (matches the
  //                 legacy ODI/ODI-3/ODI-1 detectors). If omitted, anti-chatter HYSTERESIS
  //                 close at spo2 >= baseline − hystPct.
  //   opts.hystPct  hysteresis re-rise level (default K.ODI_HYST = 2); used only when exitPct
  //                 is not given.
  // ── §∅ · THE MEASURED SpO₂ SERIES ──────────────────────────────────────────────
  // One shared helper yielding the measured SpO₂ series with absences as null.
  // Every consumer MUST skip null explicitly — null is "not measured", never 0.
  // (JS `null < 88 === true`, `null + 5 === 5`, `94 - null === 94` make implicit
  // handling a fabrication: a dropout reads as a desaturation to 0%.)
  function measuredSpO2(rows) {
    return rows.map(function (r) {
      return r.spo2 == null ? null : r.spo2;
    });
  }

  //   opts.minSec   minimum event length (samples ≈ seconds @1Hz) to keep (default 10; ODI-1
  //                 passes 0 — it counts every qualifying dip).
  //   opts.WIN/opts.pct  ceiling window (300) / percentile (90); opts.blArr precomputed array.
  //
  // Returns [{ startIdx, nadirIdx, endIdx, baseline, nadir, depth, durationSec, dipSlope, recSlope }]
  // dipSlope  = (nadir − spo2[onset]) / (nadirIdx − onset)   — neg %/s. `onset` is the last sample at the
  //             closing level before startIdx, so the two legs of an event have the same end level.
  // recSlope  = (spo2[endIdx] − nadir) / (endIdx − nadirIdx) — observed resaturation %/s
  //
  // CLOSE-MODE DECISION (DEX-EVENT-UNIFY-FOLLOWUPS-II §3): the shared primitive runs in TWO close
  // modes BY DESIGN, not one. (1) LEVEL close (exitPct === dropPct, `walkLevels`) — the COUNT family that must be
  // event-for-event with the headline ODI: detectODI (ODI-4/ODI-3), computeDesaturationProfile, SBII,
  // PRED3p, DesSev, ODI-1. (2) anti-chatter HYSTERESIS close (no exitPct) — the SATELLITE stats where
  // chatter-merging is desirable: computeDesatSlopes (MODL/clustering), post-dip HR, breathing-
  // irregularity, WtDSI. On the committed CSV both yield the SAME 14-event ODI-4 set; they can diverge
  // on edge data (a dip re-rising into the hysteresis band but not past the entry threshold). This is
  // intentional and is tagged at each call site — do NOT collapse to one mode without re-validating
  // every satellite, since the count family is contractually tied to ODI and the satellites are not.
  /* DESAT-SIDES (row 2026-12-23-the-cpapdex-spo2-baseline-follows-a-rise-longer-than-30-s) — A
     DESATURATION HAS TWO SIDES. The trailing p90 ceiling stays high for minutes after a rise of SpO2,
     so the usual level after a rise of 31 s or more read as a 3 % fall: 24 events on a night with a
     rise to 99 for 31 s each 10 min. The oximeter self-gate does not see them (pulse and fall rate are
     normal). A true dip falls into its nadir and comes back out of it; such an event does not. The
     rule examines each event and keeps the baseline as it is. m = median of 5 samples, L = the lowest
     m in the event. An event counts only when
       1. fall  — the highest m from PRE_SEC before the start to the nadir is L + RISE or more, or the
                  sample directly before the start is absent (the record start, or a gap that hides
                  the fall);
       2. rise  — the highest m from the nadir to POST_SEC after the close is L + RISE or more, or the
                  record ended in the event;
       3. held  — for an event of HELD_SEC or more: the median SpO2 before the start (a window as long
                  as the event, HELD_WIN or less) or the median of the HELD_LONG_WIN before the start is
                  L + RISE or more. A window with fewer than HELD_SEC samples cannot show a held level,
                  so it removes nothing.
     Made-up nights, design board #22091 + Tern #22096: false events 753 → 37 at 3 %, 39 → 0 at 4 %,
     with no missed dip more at 3 % and 3 more at 4 %. HELD_LONG_WIN (60 min) is a chosen number with
     no source. The removed events are counted (`levelChangeCount`), never dropped unseen.
     PRE_SEC is 60 s, equal to POST_SEC (Tern #22236 D1): a true dip that falls in 60 s opens at the
     threshold with its last step held for more than 15 s, and a 15 s look back saw 1 point of fall
     there, so it removed 24 of 24 such dips. Conditions 2 and 3 still remove the rises of 31–600 s. */
  var DESAT_SIDES = { MED_W: 5, RISE: 2, PRE_SEC: 60, POST_SEC: 60, HELD_SEC: 150, HELD_WIN: 300, HELD_LONG_WIN: 3600 };
  function _sidesMedian(vals) {
    if (!vals.length) return null;
    vals.sort(function (a, b) {
      return a - b;
    });
    return vals[vals.length >> 1];
  }
  function _sidesMedAt(spo2, i) {
    var h = DESAT_SIDES.MED_W >> 1,
      a = [];
    for (var j = i - h; j <= i + h; j++) if (j >= 0 && j < spo2.length && spo2[j] != null && isFinite(spo2[j])) a.push(spo2[j]);
    return _sidesMedian(a);
  }
  function _sidesHeld(spo2, start, win, low) {
    var a = [];
    for (var j = Math.max(0, start - win); j < start; j++) if (spo2[j] != null && isFinite(spo2[j])) a.push(spo2[j]);
    if (a.length < DESAT_SIDES.HELD_SEC) return null; // cannot show a held level
    return _sidesMedian(a) - low >= DESAT_SIDES.RISE;
  }
  function desatHasTwoSides(spo2, ev) {
    var C = DESAT_SIDES,
      n = spo2.length,
      low = Infinity,
      v,
      i;
    for (i = ev.startIdx; i <= Math.min(n - 1, ev.endIdx); i++) {
      v = _sidesMedAt(spo2, i);
      if (v != null && v < low) low = v;
    }
    if (low === Infinity) return true; // nothing measured to judge: the rule removes nothing
    var dur = ev.endIdx - ev.startIdx;
    /* The sample directly before the start is absent: the record began in the event, or a gap hides
       the fall (Tern #22236 D2). No sample there can show the fall, as no sample after a record-ended
       event can show the rise. The rule removes nothing that it cannot see. It does not look back
       across the gap to the last measured sample, because a gap can hide a change of level. */
    var before = ev.startIdx > 0 ? spo2[ev.startIdx - 1] : null;
    if (before != null && isFinite(before)) {
      var pre = -Infinity;
      for (i = Math.max(0, ev.startIdx - C.PRE_SEC); i <= ev.nadirIdx; i++) {
        v = _sidesMedAt(spo2, i);
        if (v != null && v > pre) pre = v;
      }
      if (pre - low < C.RISE) return false;
    }
    if (ev.recSlopeReason !== 'record-ended') {
      /* A long event can close while SpO2 is still low (the ceiling of a long plateau falls to it).
         For an event of HELD_SEC or more the rise may come at any later time, and rule 3 below judges
         the level before it. A short event keeps the POST_SEC limit. */
      var postEnd = dur >= C.HELD_SEC ? n - 1 : Math.min(n - 1, ev.endIdx + C.POST_SEC);
      var post = -Infinity;
      for (i = ev.nadirIdx; i <= postEnd && post - low < C.RISE; i++) {
        v = _sidesMedAt(spo2, i);
        if (v != null && v > post) post = v;
      }
      if (post - low < C.RISE) return false;
    }
    if (dur < C.HELD_SEC) return true;
    var shortHeld = _sidesHeld(spo2, ev.startIdx, Math.min(dur, C.HELD_WIN), low);
    var longHeld = _sidesHeld(spo2, ev.startIdx, C.HELD_LONG_WIN, low);
    return !(shortHeld === false && longHeld === false);
  }

  function detectDesatEvents(spo2, opts) {
    opts = opts || {};
    var n = spo2.length;
    var dropPct = opts.dropPct == null ? DexKernel.K.ODI_DROP : opts.dropPct;
    var hystPct = opts.hystPct == null ? DexKernel.K.ODI_HYST : opts.hystPct;
    var exitPct = opts.exitPct; // undefined → hysteresis close
    var minSec = opts.minSec == null ? 10 : opts.minSec;
    var WIN = opts.WIN || 300; // 5-min clinical baseline
    var blArr = opts.blArr || computeCeilingBaselineArr(spo2, WIN, opts.pct || 90); // O(n) p90 ceiling
    var events = [];
    var inEv = false,
      evStart = 0,
      evNadir = 100,
      evNadirIdx = 0,
      evBaseline = 100,
      evMissing = 0,
      prevEnd = 0;
    /* O9 — WHERE THE FALL STARTS. The event opens `dropPct` BELOW the baseline, so a fall counted from the
       baseline and timed from `startIdx` had the depth of the whole fall and the time of its last part: a
       20 s fall with a 20 s rise read 2.8 times steeper than the rise. The walk goes back from `startIdx` to
       the last sample at the level that closes an event. `startIdx` stays, because ODI, duration and hypoxic
       load read it.
       §∅: an absent sample, or the start of the record, before that level means nobody saw the fall start.
       The walk also stops where the previous event ended, so it never counts that event's rise as this fall. */
    function fallOnset() {
      var level = evBaseline - (exitPct == null ? hystPct : exitPct);
      for (var j = evStart - 1; j >= prevEnd; j--) {
        if (spo2[j] == null) return { idx: null, reason: 'absent-sample-before-the-event' };
        if (exitPct == null ? spo2[j] >= level : spo2[j] > level) return { idx: j, reason: null };
      }
      return prevEnd > 0 ? { idx: prevEnd, reason: null } : { idx: null, reason: 'record-started-in-the-fall' };
    }
    // Push a completed event (shared by the in-loop close and the end-of-record flush).
    function pushEvent(endIdxRaw) {
      // Follow-up 2026-10-08: eligibility uses MEASURED duration, not elapsed span.
      var measuredDur = endIdxRaw - evStart - evMissing;
      var ev = measuredDur < minSec ? null : eventTo(endIdxRaw); // ignore sub-minSec blips (measured, not span)
      prevEnd = endIdxRaw;
      if (ev) events.push(ev);
    }
    function eventTo(endIdxRaw) {
      var onset = fallOnset();
      var recEnd = Math.min(n - 1, endIdxRaw);
      /* ⚠️ §∅ · A TERMINAL EVENT OBSERVED NO RESATURATION, so `recSlope` is null and says why.
         `endIdxRaw === n` only at the end-of-record flush, where the clamp above pulls `recEnd` back
         to the LAST IN-EVENT sample instead of the re-rise sample every in-loop close gets. The
         arithmetic then measured the dip against itself: a flat terminal desat published
         `recSlope: 0`, which reads as "recovery was measured and it was perfectly flat" when the
         recording simply ended. Measured on main — the identical dip mid-series gives 0.7, terminal
         gives 0 — and it is averaged into the published `meanRecSlope`, so ONE terminal event drags
         a true 0.7 to 0.35 over two events. Absence is null, never an in-range number. */
      var terminal = endIdxRaw >= n;
      var recDur = Math.max(1, recEnd - evNadirIdx);
      return {
        startIdx: evStart,
        nadirIdx: evNadirIdx,
        endIdx: recEnd,
        baseline: isFinite(evBaseline) ? +evBaseline.toFixed(1) : 0,
        nadir: evNadir,
        depth: +(evBaseline - evNadir).toFixed(1),
        durationSec: endIdxRaw - evStart - evMissing,
        missingSec: evMissing,
        // Explicit gap indicator: true when the event spans unobserved samples.
        // Backward-compatible (new field); consumers must not assume continuity
        // from startIdx/endIdx alone when hasGap is true.
        hasGap: evMissing > 0,
        dipSlope: onset.idx == null ? null : +((evNadir - spo2[onset.idx]) / (evNadirIdx - onset.idx)).toFixed(3),
        dipSlopeReason: onset.reason,
        recSlope: terminal ? null : +((spo2[recEnd] - evNadir) / recDur).toFixed(3),
        recSlopeReason: terminal ? 'record-ended' : null
      };
    }
    /* OXY-L3 — THE CEILING CAN COME DOWN TO THE PERSON. It is the p90 of the last WIN samples, so a long
       desaturation fills that window with itself and the close test then passes on the plateau: 5 min and
       40 min at 85 % both published an event of 281 s. When the event holds half of the window or more,
       the close asks a second question: does SpO2 come back to the baseline the event OPENED against?
       · It comes back at sample j, and no new event opens on the way: the event runs to j.
       · It never comes back: that is a new level, not one event of hours, and the close stays here.
       · A new event opens against the present ceiling first: the close stays here, so this step can
         lengthen an event and can never swallow one.
       · A stretch of absent samples longer than WIN: nobody saw the plateau continue; it stays here. */
    function heldUntil(from) {
      if (from - evStart < WIN / 2) return -1;
      var gap = 0;
      for (var j = from; j < n; j++) {
        if (spo2[j] == null || blArr[j] == null) {
          if (++gap > WIN) return -1;
          continue;
        }
        gap = 0;
        if (exitPct == null ? spo2[j] >= evBaseline - hystPct : spo2[j] > evBaseline - exitPct) return j;
        if (spo2[j] <= blArr[j] - dropPct) return -1;
      }
      return -1;
    }
    /* THE COUNT FAMILY CLOSES ON THE LEVEL, NOT ON ONE SAMPLE (Tern #29119 E1, rules #29161).
       The close was the first sample above `baseline - drop`, so one second at 93 inside a fall to 90 made
       two events, and a 93 in each nine seconds at 92 made none. L is the median of five samples
       (`_sidesMedAt`). `low` below means at or under `baseline - dropPct`.
         1. open   — the first low sample. It opens nothing when L leaves with it and was never low.
         2. close  — L is back within LEVEL_BACK of the baseline.
         3. split  — L rises LEVEL_RISE or more from its lowest value, then falls `dropPct` or more from
                     its highest value, on a low sample: the next event starts there.
         4. end    — the first sample that is not low after the last low L. One low sample does not move
                     it. The end is not the close: a slow rise adds nothing to the duration.
         5. gap    — more than MED_W absent samples in sequence, and the last sample before them is not
                     low: the event closes at its end, because nobody saw what came next. The end of
                     the record does the same.
         6. counts — L stays low for `minSec` measured samples in sequence. Only such a stretch sets the
                     start and the end, so a short dip before it or after it is not in the event. Two
                     stretches with a pause of less than LEVEL_PAUSE measured samples are one stretch: a
                     noisy floor keeps its last part (Tern #29220).
       The rise of 3 and the return to 1 are from Levy et al. 2021 (doi:10.1038/s41746-020-00373-5). The
       median of five, and the fall of `dropPct` before a split, are choices of this file. A clean fall
       keeps each field of its event. */
    var LEVEL_BACK = 1,
      LEVEL_RISE = 3,
      LEVEL_PAUSE = 10;
    /* The stretches of rule 6 in evStart..end, as [start, end) pairs. */
    function lowStretches(end) {
      var all = [],
        cur = null,
        run = 0,
        pause = 0;
      for (var k = evStart; k < Math.min(end, n); k++) {
        if (spo2[k] == null || blArr[k] == null) continue;
        if (_sidesMedAt(spo2, k) > blArr[k] - dropPct) {
          run = 0;
          pause++;
          continue;
        }
        if (!cur || pause >= LEVEL_PAUSE) all.push((cur = { from: k, last: k, best: 0 }));
        pause = 0;
        cur.last = k;
        if (++run > cur.best) cur.best = run;
      }
      var isLow = function (k) {
        return spo2[k] != null && blArr[k] != null && spo2[k] <= blArr[k] - dropPct;
      };
      return all
        .map(function (c, at) {
          var from = c.from,
            to = c.last + 1;
          if (at === 0) from = evStart;
          else {
            while (from < c.last && !isLow(from)) from++;
            while (isLow(from - 1)) from--;
          }
          if (at === all.length - 1) to = end;
          else while (to < end && (spo2[to] == null || blArr[to] == null || isLow(to))) to++;
          return { from: from, to: to, best: c.best };
        })
        .filter(function (c) {
          return c.best >= minSec;
        });
    }
    /* `out` holds the stretches that set no lowest point. */
    function scan(from, to, out) {
      evStart = from;
      evBaseline = blArr[from];
      evMissing = 0;
      evNadir = Infinity;
      var inside = function (c) {
        return k >= c.from && k < c.to;
      };
      for (var k = from; k < to; k++) {
        if (k >= n || spo2[k] == null || blArr[k] == null) evMissing++;
        else if (spo2[k] < evNadir && !(out && out.some(inside))) {
          evNadir = spo2[k];
          evNadirIdx = k;
        }
      }
    }
    function scoreEvent(end) {
      var parts = lowStretches(end);
      if (!parts.length && minSec <= 0) parts = [{ from: evStart, to: end, best: 0 }];
      if (!parts.length) {
        prevEnd = end;
        return;
      }
      var to = parts[parts.length - 1].to,
        before = prevEnd,
        each = null;
      /* The self-gate judges each stretch, and `eventOf` gives the event of those that pass. One stretch is
         the whole event and carries nothing. */
      if (parts.length > 1)
        each = {
          list: parts.map(function (c) {
            scan(c.from, c.to);
            return { startIdx: c.from, nadirIdx: evNadirIdx, endIdx: Math.min(n - 1, c.to) };
          }),
          eventOf: function (passes) {
            var yes = parts.filter(function (_c, i) {
                return passes[i];
              }),
              no = parts.filter(function (_c, i) {
                return !passes[i];
              }),
              last = yes[yes.length - 1].to;
            prevEnd = before;
            scan(yes[0].from, last, no);
            return eventTo(last);
          }
        };
      scan(parts[0].from, to);
      var had = events.length;
      pushEvent(to);
      if (each && events.length > had) /** @type {any} */ (events[had]).stretches = each;
    }
    function walkLevels() {
      var endAt = null, // the end of rule 4, null while L is low
        seenLow = false,
        floor = 0,
        high = null, // the highest L of the pause of rule 3, null until L has risen
        highEnd = 0,
        absent = 0;
      function open(k, L) {
        inEv = true;
        evStart = k;
        evBaseline = blArr[k];
        endAt = null;
        high = null;
        floor = L;
        seenLow = L <= blArr[k] - dropPct;
      }
      /* The end when the samples stop at `stop`: rule 4, else the first sample of the last stretch that
         is not low (L can still be low there, from the samples before). Null when the last one is low. */
      function endBefore(stop) {
        if (endAt != null) return endAt;
        var k = stop;
        while (k - 1 > evStart && spo2[k - 1] > blArr[k - 1] - dropPct) k--;
        return k < stop ? k : null;
      }
      function close(k) {
        var end = endAt == null ? k : endAt;
        end = Math.max(end, heldUntil(end));
        scoreEvent(end);
        inEv = false;
        return Math.max(k, end);
      }
      for (var i = 0; i < n; i++) {
        var bl = blArr[i];
        // §∅: an absent sample, or one with no baseline, is neither low nor a recovery
        if (spo2[i] == null || bl == null) {
          absent++;
          if (!inEv || absent !== DESAT_SIDES.MED_W + 1) continue;
          endAt = endBefore(i - absent + 1);
          if (endAt != null) i = close(i);
          continue;
        }
        absent = 0;
        var L = _sidesMedAt(spo2, i),
          low = spo2[i] <= bl - dropPct; // inclusive: a dip of EXACTLY dropPct counts (ODI-4 = ≥4 %)
        if (!inEv) {
          if (low) open(i, L);
          continue;
        }
        if (L <= bl - dropPct) {
          seenLow = true;
          endAt = null;
        } else if (!low) {
          if (!seenLow) {
            inEv = false;
            continue;
          }
          if (endAt == null) endAt = i;
        }
        if (high == null && L < floor) floor = L;
        if (high == null ? L >= floor + LEVEL_RISE : L > high) {
          high = L;
          highEnd = endAt == null ? i : endAt;
        }
        if (high != null && low && L <= high - dropPct) {
          scoreEvent(highEnd);
          open(i, L);
          continue;
        }
        if (L >= bl - LEVEL_BACK) i = close(i);
      }
      if (inEv) {
        endAt = endBefore(n - absent);
        if (endAt == null) scoreEvent(n);
        else close(n);
      }
      inEv = false;
    }
    /* `closeRule: 'sample'` keeps the close from before the level: the first sample above the limit ends
       the event. Only the count for the Lapat estimate asks for it (`odi3u` in processNight). */
    var byLevel = exitPct != null && exitPct === dropPct && opts.closeRule !== 'sample';
    if (byLevel) walkLevels();
    for (var i = 0; i < n && !byLevel; i++) {
      var bl = blArr[i];
      // §∅: an absent sample is not a desaturation to 0 — skip it entirely.
      // (`null <= bl - dropPct` is TRUE; without this a dropout opens an event
      // with depth ≈ baseline.)
      // Item 1: if the event is open, count the missing sample so it does not
      // silently inflate durationSec — the gap is published as missingSec.
      if (spo2[i] == null) {
        if (inEv) evMissing++;
        continue;
      }
      /* §∅ N1-12 · NO BASELINE MEANS THE INDEX CANNOT BE SCORED, so it is unobserved, not normal.
         `computeCeilingBaselineArr` now reports null where its whole trailing window is absent —
         index 0, and the first sample after a dropout longer than WIN. Without this guard the
         comparisons coerce: `null - 4` is -4, so `spo2[i] <= -4` is false and an event silently
         never opens, while an OPEN event reads `spo2[i] >= -2` as true and closes one sample early
         against a reference that does not exist. The sample is measured but unjudgeable, so it is
         counted exactly as an absent one is — `missingSec` already publishes that span. */
      if (bl == null) {
        if (inEv) evMissing++;
        continue;
      }
      if (!inEv) {
        // inclusive <= : a dip of EXACTLY dropPct% counts (ODI-4 = ≥4%)
        if (spo2[i] <= bl - dropPct) {
          inEv = true;
          evStart = i;
          evNadir = spo2[i];
          evNadirIdx = i;
          evBaseline = bl;
          evMissing = 0;
        }
      } else {
        if (spo2[i] < evNadir) {
          evNadir = spo2[i];
          evNadirIdx = i;
        }
        // Close: hysteresis (>= bl − hystPct, anti-chatter) OR simple re-rise (> bl − exitPct).
        var reentered = exitPct == null ? spo2[i] >= bl - hystPct : spo2[i] > bl - exitPct;
        if (reentered) {
          for (var end = heldUntil(i); i < end; i++) {
            if (spo2[i] == null || blArr[i] == null) evMissing++;
            else if (spo2[i] < evNadir) {
              evNadir = spo2[i];
              evNadirIdx = i;
            }
          }
          pushEvent(i);
          inEv = false;
        }
      }
    }
    if (inEv) pushEvent(n); // flush a desat still open at EOF
    // DESAT-SIDES — ODI-1 and the minSec:0 dip count opt out (`twoSides: false`); a rise of 2 is too
    // large for a drop of 1. See desatHasTwoSides.
    if (opts.twoSides === false) return events;
    var kept = [],
      levelChange = 0;
    for (var ki = 0; ki < events.length; ki++) {
      if (desatHasTwoSides(spo2, events[ki])) kept.push(events[ki]);
      else levelChange++;
    }
    /** @type {any} */ (kept).levelChangeCount = levelChange;
    return kept;
  }

  function detectODI(spo2, drop, n, blArr, pulseSeries, lookedSec, fallSec, rules) {
    // ODI = ceiling-baseline desaturations ≥ drop% lasting ≥10s, per hour. Routed through the
    // ONE primitive with the LEVEL close (exitPct === drop, `walkLevels`), so every metric of the
    // count family scores the SAME events. (DEX-EVENT-UNIFY A)
    // FINDING 1: optional pulseSeries → artifact-gate the events (the ODI-3 path passes it). ODI-4
    // stays UNGATED here on purpose — processNight subtracts its artifacts via desat.artifactCount,
    // so gating here too would double-subtract. Back-compat: param is LAST + optional (absent ⇒
    // ungated, byte-identical to the old signature for every existing caller/test).
    var events = pulseSeries
      ? detectDesatEventsGated(spo2, { dropPct: drop, exitPct: drop, blArr: blArr }, pulseSeries, fallSec)
      : detectDesatEvents(spo2, { dropPct: drop, exitPct: drop, blArr: blArr, closeRule: rules && rules.closeRule, twoSides: rules ? rules.twoSides : undefined });
    /* §∅ N1-03 — `Math.max(hrs, 0.01)` TURNED "NO MEASURED HOURS" INTO A DENOMINATOR (residue
       2026-11-15-oxydex-detectodi-publishes-zero-over-all-null). `n` is the MEASURED sample count
       since the caller stopped passing `rows.length` (the ANALYZABLE HOURS note at the call site),
       so an all-absent SpO2 column arrives here as `n = 0`: the clamp divided 0 events by 0.01 h and
       published ODI 0.0/hr, the most reassuring reading of a night nothing examined. The clamp stays
       for a short MEASURED night, where it does guard a division by zero, and the floor below refuses
       before it can stand in for absence. 60 measured samples is this file's own support floor for a
       published statistic over this column — `computeSpO2Shape`'s `m < 60` and the 5-minute binner's
       `hrCovered >= 60` — and under a minute of measured signal there is no index to publish.
       THE MEMBERS GO NULL AND THE OBJECT STAYS, because `buildFlags` and `computeCrossSignal`
       dereference `odi4.rate` and `odi4.count` with no guard: a bare `null` here would throw at
       those two sites instead of refusing. `null >= 5` is false, so no flag fires, and the five
       consumers that would have read a null as a number are guarded in this same change. */
    var ODI_MIN_MEASURED = 60;
    if (!(n >= ODI_MIN_MEASURED)) return { count: null, rate: null };
    // `n` decides whether there is an index; `lookedSec` (optional, last) is the time it is a rate over.
    var hrs = (lookedSec != null ? lookedSec : n) / 3600;
    /* B2 — the measured samples no ceiling judged: the window after a gap held under half its length of
       signal. Published beside the count so the unjudged span is a number, not a silence. */
    var unjudged = 0;
    for (var ui = 0; ui < spo2.length; ui++) if (blArr && blArr[ui] == null && spo2[ui] != null) unjudged++;
    // Written only when the gate left an event out, so a night with none keeps its bytes.
    var left = /** @type {any} */ (events).leftOut;
    return {
      ...(left && left.n ? { artifactExcluded: left.n, artifactFastFall: left.fast, rateUngated: +((events.length + left.n) / Math.max(hrs, 0.01)).toFixed(1) } : {}),
      count: events.length,
      rate: +(events.length / Math.max(hrs, 0.01)).toFixed(1),
      // DESAT-SIDES — the events that the two-sides rule removed as a change of level.
      levelChangeCount: /** @type {any} */ (events).levelChangeCount,
      ceilingUnjudgedSec: unjudged,
      /* SPN-1 — the samples the ceiling histogram turned away: a number outside its 0..100 domain, or
         a non-finite one. Written only when something was refused, so a clean night's export bytes
         hold still (`undefined` keeps the key out of the serialized object). */
      ceilingRefusedSec: (blArr && blArr.refused) || undefined,
      ceilingUnjudgedReason: blArr && blArr.underfilled ? 'ceiling-window-underfilled-after-gap' : unjudged ? 'ceiling-window-empty' : null
    };
  }

  /* JAY-OXY-3/4 — HOW MANY SAMPLES OF ONE CHANNEL WERE MEASURED. A detector that guards on `rows.length`
     reads a full-length night with an empty channel as "looked and found nothing", and then publishes 0. */
  function _measuredN(rows, key) {
    var c = 0;
    for (var i = 0; i < (rows ? rows.length : 0); i++) if (rows[i] && rows[i][key] != null && isFinite(rows[i][key])) c++;
    return c;
  }

  function detectSpikes(rows) {
    // null = the pulse was not measured. [] = it was, and no spike is there.
    if (rows.length > 0 && _measuredN(rows, 'hr') === 0) return null;
    var spikes = [],
      lastIdx = -CFG.SPIKE_COOLDOWN_SEC * 2,
      n = rows.length;
    for (var i = 10; i < n - 20; i++) {
      if (rows[i].motion > 0) continue;
      if (i - lastIdx < CFG.SPIKE_COOLDOWN_SEC) continue;
      // Skip if any sample in the 10-sample baseline window has motion (corrupts baseline)
      var motionInWindow = false;
      for (var k = i - 10; k < i; k++) {
        if (k >= 0 && rows[k].motion > 0) {
          motionInWindow = true;
          break;
        }
      }
      if (motionInWindow) continue;
      /* §∅ — the baseline summed an absent second as 0 BPM while `cnt` counted it, so `bl` ran low
         and `peakRise12 = peak - bl` ran high: a hole in the HR column manufactured a spike that
         passed the 20 BPM rise test. The sum now takes the MEASURED seconds only. Half of the
         10-second window must have been measured for a baseline to exist — the loop starts at
         i = 10, so a hole-free night always holds all ten and the floor refuses nothing it used to
         report. The trigger sample itself is read under `_has`, like the two lookaheads below:
         without it `localMax12` was `null` and `peakRise12` a number built from `-bl` alone. */
      var SPIKE_BL_MIN_N = 5;
      var bl = 0,
        cnt = 0;
      for (var k = i - 10; k < i; k++) {
        if (k >= 0 && _has(rows[k].hr)) {
          bl += rows[k].hr;
          cnt++;
        }
      }
      if (cnt < SPIKE_BL_MIN_N || !_has(rows[i].hr)) continue;
      bl /= cnt;
      // Detection trigger: 12-sample lookahead to fire early in the ramp
      var localMax12 = rows[i].hr;
      for (var j = i; j < Math.min(i + 12, n); j++) if (_has(rows[j].hr) && rows[j].hr > localMax12) localMax12 = rows[j].hr;
      var peakRise12 = localMax12 - bl;
      if (localMax12 < CFG.HR_SPIKE_MIN_PEAK || peakRise12 < 20) continue;
      var sustain = 0;
      for (var j = i; j < Math.min(i + 18, n); j++) if (_has(rows[j].hr) && rows[j].hr >= Math.max(CFG.HR_SPIKE_MIN_PEAK, bl + 12)) sustain++;
      if (sustain < 5) continue;
      // Peak reporting: wider 40-sample window so fast-rising spikes aren't under-reported
      var localMax40 = localMax12;
      for (var j = i + 12; j < Math.min(i + 40, n); j++) if (_has(rows[j].hr) && rows[j].hr > localMax40) localMax40 = rows[j].hr;
      var dur = 0;
      for (var j = i; j < Math.min(i + 30, n); j++) if (_has(rows[j].hr) && rows[j].hr >= CFG.HR_SPIKE_MIN_PEAK) dur++;
      var mfm = rows[i].t.getUTCHours() * 60 + rows[i].t.getUTCMinutes() + rows[i].t.getUTCSeconds() / 60;
      /* ── FIRMWARE ARTIFACT REJECTION (O2RING-HOURLY-HR-ARTIFACT-2026-08-02) ──────────────────
         A heart cannot accelerate 20 BPM in one second. The vendor (Wellue, 2026-05-14) confirmed a
         timer-driven firmware routine near the top of each clock hour that transiently double-counts
         cardiac cycles, producing a step of +21..25 BPM in a SINGLE 1 Hz sample with SpO2 flat and
         motion zero.

         THIS IS A BACKSTOP, NOT THE PRIMARY DEFENCE — and saying so matters, because the obvious
         reading of the raw CSV (the spike clears MIN_PEAK, motion is 0, and the 8-13 s plateau passes
         `sustain`) suggests it reaches hrSpikes. It does not: `cleanArtifactHR` runs FIRST and removes
         the impossible SAMPLES (HR_ARTIFACT_JUMP = 20 BPM/s unconditionally, or 15 within ±2 min of an
         hour), so `detectSpikes` normally never sees the excursion at all. What this catches is the
         residue that upstream pass misses: an onset in [15, 20) BPM/s occurring AWAY from a clock hour,
         where the soft clock-gated threshold does not apply — 1 of 44 artifacts in the corpus.

         The discriminator is the ONSET RATE, not the clock alignment. Measured over the corpus's 37
         O2Ring nights, per detected spike (on RAW rows, i.e. before cleanArtifactHR):
             affected nights (<= 2026-05-27): median 22 BPM/s, max 56   — 45 of 75 at >= 15
             clean nights    (>= 2026-05-28): median  5 BPM/s, max  7   —  0 of 13 at >= 15
         So a >=15 BPM/s bar has better than 2x headroom over the fastest genuine arousal this device
         has ever reported, and rejects NOTHING on the clean control. Onset is preferred over "within
         60 s of the hour" deliberately: clock alignment is corroborating evidence, but a real arousal
         may fall near an hour by chance (1.7 % of the time) and must not be deleted for it. 30 of the
         75 affected-night spikes have normal onsets and are kept — this rejects events, not nights.

         REJECTED, NOT SILENTLY DROPPED. The vendor's advice was "ignore +-60 s around each hour";
         that is a silent correction, and this repo declares instead (cf. quality.timingSource). The
         event is returned with `artifact:true` so a caller can still see it, and the honest count is
         published beside the raw one. */
      var onsetRise = 0;
      for (var j = Math.max(1, i - 2); j < Math.min(i + 14, n); j++) {
        var stepUp = _has(rows[j].hr) && _has(rows[j - 1].hr) ? rows[j].hr - rows[j - 1].hr : 0;
        if (stepUp > onsetRise) onsetRise = stepUp;
      }
      var secPastHour = rows[i].t.getUTCMinutes() * 60 + rows[i].t.getUTCSeconds();
      var isArtifact = onsetRise >= CFG.HR_SPIKE_MAX_PHYSIOLOGIC_RISE;
      spikes.push({
        time: fmtTimeFull(rows[i].t),
        baseline: Math.round(bl),
        peak: localMax40,
        duration: dur,
        spo2: rows[i].spo2,
        mfm: mfm,
        onsetRise: onsetRise,
        // Corroborating only — never the rejection criterion. 60 s of 3600 = 1.7 % by chance.
        clockAligned: secPastHour <= 60 || secPastHour >= 3540,
        artifact: isArtifact,
        artifactReason: isArtifact ? 'onset ' + onsetRise + ' BPM/s exceeds the ' + CFG.HR_SPIKE_MAX_PHYSIOLOGIC_RISE + ' BPM/s physiologic ceiling — firmware double-count, not a heart' : null
      });
      lastIdx = i;
    }
    return spikes;
  }

  function detectPeriodicity(spikes) {
    if (!spikes || spikes.length < 3) return null;
    var times = spikes.map(function (s) {
      return parseTimeStr(s.time);
    });
    // ∅ ABSENCE IS NULL: a spike whose time could not be read (null) is not an event at 00:00:00. The
    // midnight roll-over is tracked against the last READ time, and an interval is measured only between
    // two ADJACENT spikes that both carry one — no interval is invented across an unreadable stamp.
    var lastRead = null;
    for (var i = 0; i < times.length; i++) {
      if (times[i] == null) continue;
      if (lastRead != null) while (times[i] < lastRead) times[i] += 86400;
      lastRead = times[i];
    }
    var intervals = [];
    for (var i = 1; i < times.length; i++) {
      if (times[i] != null && times[i - 1] != null) intervals.push(Math.round((times[i] - times[i - 1]) / 60));
    }
    if (intervals.length < 3) return null;
    var sorted = intervals.slice().sort(function (a, b) {
      return a - b;
    });
    var med = sorted[Math.floor(sorted.length / 2)];
    var kept = intervals.filter(function (v) {
      return Math.abs(v - med) <= 10;
    });
    if (kept.length < 3) return null;
    var avgInterval = Math.round(
      kept.reduce(function (x, y) {
        return x + y;
      }, 0) / kept.length
    );
    var spread = maxOf(kept) - minOf(kept);
    var regularity = intervals.length ? kept.length / intervals.length : 0;
    var pattern = null;
    if (regularity >= 0.8 && avgInterval >= 50 && avgInterval <= 75 && spread <= 6) pattern = 'REGULAR';
    else if (regularity >= 0.8 && avgInterval >= 20 && avgInterval <= 45 && spread <= 6) pattern = 'PLM_CANDIDATE';
    else if (regularity >= 0.7 && avgInterval >= 75 && avgInterval <= 105 && spread <= 8) pattern = 'REM_BOUNDARY';
    else return null;
    return { avg: avgInterval, spread: spread, pattern: pattern, intervals: kept };
  }

  // ∅ ABSENCE IS NULL: an unreadable stamp is null, never 0 (00:00:00 is a real time of day).
  function parseTimeStr(s) {
    var m = typeof s === 'string' ? s.match(/(\d{2}):(\d{2}):(\d{2})/) : null;
    return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : null;
  }

  // ── OXYDEX-PB-DETECTOR §2 · the periodicity gate ──────────────────────────────────────────────
  // Four criteria, ALL gating. The predecessor counted crossings of an ABSOLUTE 95 % level inside a
  // fixed window, so nothing it computed depended on the SPACING of those crossings — it measured
  // hypoxemia burden (r = +0.893 against time-below-95) and could not separate a periodic night from
  // an aperiodic one with the same burden.
  //
  //   1. crossings of the wearer's OWN rolling-median baseline, not a fixed 95 %
  //   2. cycle length inside the clinical CSR window, from DISJOINT half-cycle pairs (§2.2: the
  //      sliding view in computePatternScores reports 2k-1 cycles for k, so 2 would satisfy ">= 3")
  //   3. >= PB_MIN_CYCLES consecutive in-window cycles
  //   4. those cycle lengths REGULAR (CV < PB_MAX_CYCLE_CV) — §2.3 measured that criteria 1-3 alone
  //      fire on 40/40 red-noise seeds, because a red series crosses its own baseline at intervals
  //      set by its correlation time. A run-length test is not a periodicity test.
  /* 🔴 §∅: THE MEDIAN IS OVER PRESENT VALUES ONLY. `Array.prototype.sort` with `a - b` coerces `null`
     to 0, so a window holding dropouts used to sort them to the FRONT and drag the median down —
     a baseline pulled toward 0 by absence, against which real samples then read as huge positive
     excursions. A window with nothing present has no baseline: `null`, never a number. */
  function pbRollingMedianBaseline(x, win) {
    var half = win >> 1,
      n = x.length,
      out = new Array(n);
    for (var i = 0; i < n; i++) {
      var lo = i - half < 0 ? 0 : i - half,
        hi = i + half > n - 1 ? n - 1 : i + half;
      var seg = [];
      for (var k = lo; k <= hi; k++) if (_has(x[k])) seg.push(x[k]);
      if (!seg.length) {
        out[i] = null;
        continue;
      }
      seg.sort(function (a, b) {
        return a - b;
      });
      out[i] = seg[seg.length >> 1];
    }
    return out;
  }

  // Baseline crossings, with an amplitude guard so integer dither is not an oscillation.
  function pbCrossingIndices(spo2, cfg) {
    var base = pbRollingMedianBaseline(spo2, cfg.PB_BASELINE_WIN_SEC),
      cross = [],
      lastSign = 0,
      extreme = 0;
    for (var i = 0; i < spo2.length; i++) {
      /* 🔴 §∅: an absent sample is NOT a deviation. `null - base` is `-base`, so every dropout used to
         read as the deepest excursion the trace could hold, closing one half-cycle and opening the
         next — regularly spaced dropouts in a FLAT trace manufactured a periodic-breathing episode
         (measured: 1 episode on a 960 s flat trace with a 30 s hole each minute). A hole also closes
         no excursion: `lastSign`/`extreme` are left untouched, so the crossing on the far side is
         judged against the last REAL sample, and no crossing is ever claimed at a gap boundary. */
      if (!_has(spo2[i]) || !_has(base[i])) continue;
      var d = spo2[i] - base[i];
      var s = d > 0 ? 1 : d < 0 ? -1 : 0;
      if (s === 0) continue;
      if (lastSign === 0) {
        lastSign = s;
        extreme = d;
        continue;
      }
      if (s === lastSign) {
        if (Math.abs(d) > Math.abs(extreme)) extreme = d;
        continue;
      }
      // A sign flip closes an excursion; keep it only if that excursion was deep enough. Half of
      // PB_MIN_AMP because the guard applies per half-cycle, peak-to-trough spans two.
      if (Math.abs(extreme) >= cfg.PB_MIN_AMP / 2) cross.push(i);
      lastSign = s;
      extreme = d;
    }
    return cross;
  }

  // Returns the periodicity verdict for one SpO2 series (1 Hz). Pure — no rows, no clock.
  function detectSpO2Periodicity(spo2, opts) {
    var cfg = opts || CFG;
    var cross = pbCrossingIndices(spo2, cfg),
      halves = [];
    for (var i = 1; i < cross.length; i++) halves.push(cross[i] - cross[i - 1]);
    // DISJOINT pairing (i += 2). A sliding pair would double-count: see §2.2.
    var cycles = [];
    for (var j = 0; j + 1 < halves.length; j += 2) cycles.push(halves[j] + halves[j + 1]);
    var best = 0,
      bestLens = [],
      run = 0,
      runLens = [];
    for (var k = 0; k < cycles.length; k++) {
      var c = cycles[k];
      if (c >= cfg.PB_CYCLE_MIN_SEC && c <= cfg.PB_CYCLE_MAX_SEC) {
        run++;
        runLens.push(c);
        if (run > best) {
          best = run;
          bestLens = runLens.slice();
        }
      } else {
        run = 0;
        runLens = [];
      }
    }
    var cv = null,
      med = null;
    if (bestLens.length) {
      var sorted = bestLens.slice().sort(function (a, b) {
        return a - b;
      });
      med = sorted[sorted.length >> 1];
    }
    if (bestLens.length > 1) {
      var m =
        bestLens.reduce(function (a, b) {
          return a + b;
        }, 0) / bestLens.length;
      cv =
        Math.sqrt(
          bestLens.reduce(function (s, b) {
            return s + (b - m) * (b - m);
          }, 0) / bestLens.length
        ) / m;
    }
    // Criterion 4 gates: a run that is long enough but IRREGULAR is not periodic breathing.
    var periodic = best >= cfg.PB_MIN_CYCLES && cv !== null && cv < cfg.PB_MAX_CYCLE_CV;

    // EPISODES — maximal runs of in-window cycles that also clear the count and regularity gates.
    // Cycle j is built from halves[2j] + halves[2j+1], so it spans cross[2j] .. cross[2j+2]; a run of
    // cycles a..b therefore spans cross[2a] .. cross[2b+2].
    // A whole maximal run is accepted or rejected as ONE unit — a long in-window but irregular stretch
    // is NOT re-scanned for a regular sub-run. That is deliberate and conservative: this detector exists
    // because the predecessor over-called, and searching sub-runs for the most regular window is exactly
    // the multiple-comparisons move that let a random dip train look periodic (§2.3).
    var episodes = [],
      runStart = -1,
      curLens = [];
    function closeRun(endCycleIdx) {
      if (runStart >= 0 && curLens.length >= cfg.PB_MIN_CYCLES) {
        var mm =
          curLens.reduce(function (a, b) {
            return a + b;
          }, 0) / curLens.length;
        var vv =
          Math.sqrt(
            curLens.reduce(function (s, b) {
              return s + (b - mm) * (b - mm);
            }, 0) / curLens.length
          ) / mm;
        if (vv < cfg.PB_MAX_CYCLE_CV) {
          var sIdx = cross[2 * runStart],
            eIdx = cross[2 * endCycleIdx + 2];
          if (sIdx != null && eIdx != null) episodes.push({ startIdx: sIdx, endIdx: eIdx, cycles: curLens.length, cycleLen: +mm.toFixed(1), cycleCV: +vv.toFixed(4) });
        }
      }
      runStart = -1;
      curLens = [];
    }
    /* 🔴 §∅ + the owner's 2026-09-17 ruling (a DISCONTINUITY refuses; reduced COVERAGE annotates):
       a cycle whose span contains absent samples does not describe ONE continuous stretch of signal,
       so it cannot be counted toward the regularity of an episode. Guarding the crossings alone is not
       enough — with no crossing inside a gap, the two real crossings either side merge into one long
       half-cycle that can still land inside the 40..130 s window, so a dropout would quietly JOIN two
       oscillating stretches into one longer "episode". The run breaks instead, exactly as an
       out-of-window cycle breaks it; the stretches either side stand or fall on their own cycles. */
    var spanHasGap = function (a, b) {
      var lo = cross[2 * a],
        hi = cross[2 * b + 2];
      if (lo == null || hi == null) return true;
      for (var q = lo; q <= hi && q < spo2.length; q++) if (!_has(spo2[q])) return true;
      return false;
    };
    for (var e = 0; e < cycles.length; e++) {
      if (cycles[e] >= cfg.PB_CYCLE_MIN_SEC && cycles[e] <= cfg.PB_CYCLE_MAX_SEC && !spanHasGap(e, e)) {
        if (runStart < 0) runStart = e;
        curLens.push(cycles[e]);
      } else closeRun(e - 1);
    }
    closeRun(cycles.length - 1);

    return {
      periodic: periodic,
      longestRun: best,
      cycleLen: med,
      cycleCV: cv === null ? null : +cv.toFixed(4),
      nCycles: cycles.length,
      episodes: episodes
    };
  }

  // OXYDEX-PB-DETECTOR §2 — this now GATES on periodicity. It used to flag a fixed 300 s window on
  // (lowMotion && >=40 samples below an ABSOLUTE 95 % && >=6 crossings of that same level), so nothing
  // it computed depended on the SPACING of the crossings: it tracked hypoxemia burden (r = +0.893 with
  // time-below-95) and could not tell a periodic night from an aperiodic one of equal burden.
  //
  // The 300 s window could not survive the fix. A cycle may run to PB_CYCLE_MAX_SEC = 130 s, so four
  // consecutive cycles need up to 520 s — an episode that cannot fit in the window it was scored in.
  // Episodes are therefore VARIABLE-LENGTH runs, which is also how AASM defines them.
  // Low-motion rejection is kept: it is an artifact guard, independent of periodicity.
  function detectOscillations(rows) {
    var n = rows.length,
      flagged = [],
      spo2Series = [],
      si;
    for (si = 0; si < n; si++) spo2Series.push(rows[si].spo2);
    var pb = detectSpO2Periodicity(spo2Series, CFG);
    for (var ei = 0; ei < pb.episodes.length; ei++) {
      var ep = pb.episodes[ei],
        cross = 0,
        below = 0,
        motion = 0,
        span = Math.max(ep.endIdx - ep.startIdx, 1);
      for (var j = ep.startIdx + 1; j <= ep.endIdx && j < n; j++) {
        /* 🔴 A HOLE USED TO MANUFACTURE TWO CROSSINGS. `null >= 90` is false, so a dropout read as
           "below" on the way in and the recovery read as a crossing on the way out — fabricated
           oscillation, in the detector whose output IS the periodic-breathing finding. Both samples
           must be present for a crossing to be counted, and an absent second is not time below the
           threshold. */
        if (_has(rows[j - 1].spo2) && _has(rows[j].spo2) && rows[j - 1].spo2 >= CFG.SPO2_OSC_THRESHOLD !== rows[j].spo2 >= CFG.SPO2_OSC_THRESHOLD) cross++;
        if (_has(rows[j].spo2) && rows[j].spo2 < CFG.SPO2_OSC_THRESHOLD) below++;
        if (rows[j].motion > 0) motion++;
      }
      // Motion artifact can manufacture a regular-looking trace; reject the episode, not the night.
      if (motion / span >= 0.08) continue;
      // OXYDEX-NODE-EXPORT-ENVELOPE §2b: retain the episode's start INDEX + absolute floating tMs so
      // the node-export can emit one periodic_breathing event per episode (Clock Contract §6).
      flagged.push({
        cross: cross,
        below: below,
        start: fmtTimeFull(rows[ep.startIdx].t),
        startIdx: ep.startIdx,
        tMs: rows[ep.startIdx].tMs,
        windowSec: span,
        cycles: ep.cycles,
        cycleLen: ep.cycleLen,
        cycleCV: ep.cycleCV
      });
    }
    var totalCross = flagged.reduce(function (s, w) {
      return s + w.cross;
    }, 0);
    /* §∅ — THE DETECTOR EXAMINED NOTHING, SO ITS COUNTS ARE NOT ZERO. `flagged.length` reads 0 both
       for a night of 900 measured seconds carrying no periodic breathing and for a night whose SpO2
       channel never reported, and those are opposite findings. Measured 2026-11-15 through
       `processNight` over 900 rows carrying `spo2: null`: `episodeCount: 0` reached
       `computeSleepStabilityScore`, where s4 reads `(20 - 0) / 20` as a PERFECT 100. It was the ONLY
       surviving component, so the renormaliser published `score: 100, grade: "Good"` over a night
       with no SpO2 at all — the most reassuring answer the scale can express, from a channel that
       reported nothing. The criterion is zero MEASURED samples, never zero rows and never a coverage
       fraction: reduced coverage still describes one stretch of signal and keeps its value, while a
       channel that never reported has nothing to describe (owner ruling 2026-09-17). `first` and
       `last` already report null here, and the leading display keys keep their frozen shape. */
    var _nMeasuredSpo2 = 0;
    for (si = 0; si < n; si++) if (rows[si].spo2 != null && isFinite(rows[si].spo2)) _nMeasuredSpo2++;
    var _oscExamined = _nMeasuredSpo2 > 0;
    // NOTE: the leading 5 keys are the FROZEN display shape (the export element serializes them
    // verbatim). `episodes` is added LAST and is stripped back off by processNight (→ oscEpisodes),
    // so the per-night export element stays byte-identical.
    return {
      episodeCount: _oscExamined ? flagged.length : null,
      peakCrossings: !_oscExamined
        ? null
        : flagged.length
          ? Math.max.apply(
              null,
              flagged.map(function (w) {
                return w.cross;
              })
            )
          : 0,
      totalCrossings: _oscExamined ? totalCross : null,
      first: flagged.length ? flagged[0].start : null,
      last: flagged.length ? flagged[flagged.length - 1].start : null,
      // `windowSec` is now the episode's OWN duration, not the retired fixed 300 s scan window — an
      // episode of >= 4 cycles at up to 130 s each cannot fit in 300 s. `cycles`/`cycleLen`/`cycleCV`
      // are added LAST so the leading keys stay the frozen display shape.
      episodes: flagged.map(function (w) {
        return {
          tMs: w.tMs != null ? w.tMs : null,
          startIdx: w.startIdx,
          cross: w.cross,
          below: w.below,
          windowSec: w.windowSec,
          cycles: w.cycles,
          cycleLen: w.cycleLen,
          cycleCV: w.cycleCV
        };
      })
    };
  }

  // Shared flag severity derivation — single source of truth used by
  // buildFlags, parseSummaryCSV, and parseJSONL so all paths are consistent.
  function _flagSev(f) {
    if (f === 'OK') return 'ok';
    var BAD = ['CRITICAL', 'T90_', 'T95_HIGH', 'ODI4_ABNORMAL', 'BRADYCARDIA', 'POOR_STABILITY', 'SBII_Q5', 'PRED3P_Q5'];
    for (var _i = 0; _i < BAD.length; _i++) if (f.indexOf(BAD[_i]) >= 0) return 'bad';
    if (f.indexOf('NOCTURNAL_STRESS') >= 0) {
      var _m = f.match(/\((\d+)\)/);
      return _m && parseInt(_m[1], 10) >= 80 ? 'bad' : 'warn';
    }
    var WARN = [
      'PERIODIC',
      'BLUNTED',
      'HIGH_AROUSAL',
      'BORDERLINE',
      'ODI4_BORDERLINE',
      'ODI3_ELEVATED',
      'HR_SPIKES',
      'MAX_HR',
      'HRV_LOW',
      'HRV_HR_RISING',
      'RESTLESS',
      'TACHYCARDIA',
      'WTDSI_ELEVATED',
      'SBII_Q4',
      'PRED3P_Q4'
    ];
    for (var _j = 0; _j < WARN.length; _j++) if (f.indexOf(WARN[_j]) >= 0) return 'warn';
    return 'info';
  }
  /* ∅ REDUCED COVERAGE ANNOTATES (owner ruling 2026-09-17; Tern batch 56 B6, Kestrel #11476).
     A night whose probe read SpO₂ on 12.5 % of its rows published `OK` and "Clean night": every presence
     guard passed on the one measured island. The share is `nSpo2 / n` (`computeStats`: `n` counts rows,
     `nSpo2` the rows with a finite SpO₂). Below MEASURED_SHARE_FLOOR the verdict names the night as not
     fully assessed and the severity line carries the share; every value keeps its number. The floor is
     a stated engineering floor, not a literature value. An unreadable share (no `n`, no `nSpo2`) is
     `null` and changes nothing, so a caller that passes no counts reads as before. */
  var MEASURED_SHARE_FLOOR = 0.5;
  function measuredShare(stats) {
    if (!stats || !(stats.n > 0) || stats.nSpo2 == null || !isFinite(stats.nSpo2)) return null;
    return Math.min(1, Math.max(0, stats.nSpo2 / stats.n));
  }
  function buildFlags(stats, spikes, period, osc, odi4, odi3, hrv, motion, stab, hrProf, cross, spo2Adv, comp, sbii, pred3p) {
    var f = [];
    if (stats.t90pct > 1) f.push({ code: 'T90_ELEVATED', sev: 'bad' });
    if (stats.t95pct > 15) f.push({ code: 'T95_HIGH', sev: 'bad' });
    // ∅ `null <= 88` is TRUE in JS, so an UNMEASURED nadir raised a 'bad' critical-dip flag. Not in the survey; the
    // c76326c67f23 plant found it (its sibling pNN3 / stability comparisons below were already guarded).
    if (stats.minSpo2 != null && stats.minSpo2 <= 88) f.push({ code: 'SPO2_CRITICAL_DIP', sev: 'bad' });
    if (odi4.rate >= 5) f.push({ code: 'ODI4_ABNORMAL', sev: 'bad' });
    else if (odi4.rate >= 2) f.push({ code: 'ODI4_BORDERLINE', sev: 'warn' });
    if (odi3.rate >= 15) f.push({ code: 'ODI3_ELEVATED', sev: 'warn' });
    if (spikes && spikes.length >= 4) f.push({ code: 'HR_SPIKES(' + spikes.length + ')', sev: 'warn' });
    if (period) {
      var sv = period.pattern === 'PLM_CANDIDATE' ? 'warn' : 'info';
      f.push({ code: period.pattern + '~' + period.avg + 'min', sev: sv });
    }
    if (osc.episodeCount >= 4) f.push({ code: 'PERIODIC_BREATHING(' + osc.episodeCount + ')', sev: 'warn' });
    if (stats.maxHr > 105) f.push({ code: 'MAX_HR(' + stats.maxHr + ')', sev: 'warn' });
    if (hrv) {
      /* `null < 0.2` is TRUE, so an absent proxy would raise a LOW-pNN3 warning naming `null`.
         The sibling comparisons below are safe by luck of direction (`null > 1.5` and
         `null > 65` are both false); this one is guarded because it is not. */
      if (hrv.pnn3 != null && hrv.pnn3 < 0.2) f.push({ code: 'HRV_LOW_pNN3(' + hrv.pnn3 + '%)', sev: 'warn' });
      if (hrv.hrSlope > 1.5) f.push({ code: 'HRV_HR_RISING(' + hrv.hrSlope + 'bpm/hr)', sev: 'warn' });
      if (hrv.hrFloor > 65) f.push({ code: 'HRV_FLOOR_HIGH(' + hrv.hrFloor + ')', sev: 'info' });
    }
    if (stats.cadenceThinnedMs != null) f.push({ code: 'CADENCE_THINNED(' + +(stats.cadenceThinnedMs / 1000).toFixed(2) + 's)', sev: 'info' });
    if (stats.cadenceMs != null) f.push({ code: 'CADENCE_HELD(' + +(stats.cadenceMs / 1000).toFixed(1) + 's)', sev: 'info' });
    if (stats.artifactHrCleaned > 0) f.push({ code: 'HR_ARTIFACT_CLEANED(' + stats.artifactHrCleaned + ')', sev: 'info' });
    if (stats.artifactHrDoubled > 0) f.push({ code: 'HR_DOUBLED_REMOVED(' + stats.artifactHrDoubled + ')', sev: 'info' });
    if (stats.artifactSpikesRemoved > 0) f.push({ code: 'CLOCK_SPIKES_REMOVED(' + stats.artifactSpikesRemoved + ')', sev: 'info' });
    if (stats.sensorWarmupTrimmed > 0) f.push({ code: 'SENSOR_WARMUP_TRIMMED(' + stats.sensorWarmupTrimmed + ')', sev: 'info' });
    if (stats.sensorCooldownTrimmed > 0) f.push({ code: 'SENSOR_COOLDOWN_TRIMMED(' + stats.sensorCooldownTrimmed + ')', sev: 'info' });
    if (stats.nadirArtifactExcluded > 0) f.push({ code: 'SPO2_NADIR_GATED(' + stats.minSpo2Raw + '→' + stats.minSpo2 + ')', sev: 'info' });
    if (motion && motion.arousalIndex >= 40) f.push({ code: 'RESTLESS_NIGHT(' + motion.arousalIndex + '%)', sev: 'warn' });
    if (stab && stab.score != null && stab.score < 50) f.push({ code: 'POOR_STABILITY(' + stab.score + ')', sev: 'bad' });
    if (hrProf && hrProf.bradyCount > 0) f.push({ code: 'BRADYCARDIA(' + hrProf.bradyCount + ')', sev: 'bad' });
    if (hrProf && hrProf.tachyCount > 0) f.push({ code: 'TACHYCARDIA_EVENTS(' + hrProf.tachyCount + ')', sev: 'warn' });
    if (cross && cross.divergePct >= 75 && osc && osc.episodeCount >= 6) f.push({ code: 'BLUNTED_AROUSAL(' + cross.divergePct + '%)', sev: 'warn' });
    if (cross && cross.autoArousalIdx >= 5) f.push({ code: 'HIGH_AROUSAL_IDX(' + cross.autoArousalIdx + ')', sev: 'warn' });
    if (comp && comp.nsi >= 80) f.push({ code: 'NOCTURNAL_STRESS(' + comp.nsi + ')', sev: 'bad' });
    else if (comp && comp.nsi >= 60) f.push({ code: 'NOCTURNAL_STRESS(' + comp.nsi + ')', sev: 'warn' });

    if (spo2Adv && spo2Adv.wtdsi > 5) f.push({ code: 'WTDSI_ELEVATED(' + spo2Adv.wtdsi + ')', sev: 'warn' });
    if (sbii && sbii.sbiiQ === 'Q5(high)') f.push({ code: 'SBII_Q5(' + sbii.sbii + ')', sev: 'bad' });
    if (sbii && sbii.sbiiQ === 'Q4') f.push({ code: 'SBII_Q4(' + sbii.sbii + ')', sev: 'warn' });
    if (pred3p && pred3p.pred3pQ === 'Q5(high)') f.push({ code: 'PRED3P_Q5(' + pred3p.pred3p + '%)', sev: 'bad' });
    if (pred3p && pred3p.pred3pQ === 'Q4') f.push({ code: 'PRED3P_Q4(' + pred3p.pred3p + '%)', sev: 'warn' });
    /* ∅ ABSENCE-SURVEY c76326c67f23: every comparison against a NULL stat is false, so a night with nothing
       measured fell through to OK, a positive verdict over unmeasured input (the shape #3283 fixed for the CPAP
       acquisition's COMPLETE). OK now needs the core statistics measured; otherwise the night is named as not
       fully assessed. */
    var share = measuredShare(stats);
    if (share != null && share < MEASURED_SHARE_FLOOR) f.push({ code: 'NOT_FULLY_ASSESSED', sev: 'info', measuredShare: Math.round(share * 1000) / 1000 });
    if (!f.length) {
      var coreMeasured = stats.t90pct != null && stats.minSpo2 != null && stats.maxHr != null;
      f.push(coreMeasured ? { code: 'OK', sev: 'ok' } : { code: 'NOT_FULLY_ASSESSED', sev: 'info' });
    }
    return f;
  }

  // ═══════════════════════════════════════════
  // v14 — NEW ANALYSIS FUNCTIONS
  // ═══════════════════════════════════════════

  // Hypoxic Burden: area-under-curve below SpO2=94% (%-min total & %-min/hr rate).
  // More sensitive than ODI for sustained mild desaturation patterns.
  // Clinical reference: >25 %-min/hr is considered elevated.
  /* §∅ — `null < 94` is TRUE and `94 - null` is 94, so EVERY absent second added the maximum
     possible burden, as though SpO2 had been 0. On a metric whose own reference is ">25 %-min/hr is
     elevated" that turns dropout into severe hypoxia. Sibling of the `computeTIndex` case above and
     of the `computeStats` fix that preceded both.
     The sum and the duration are now both over MEASURED seconds — self-consistent, and the same rule
     computeStats adopted ("every rate below divides by the measured count"). `measuredSec` is
     published so the denominator is visible; nothing measured ⇒ null, never 0. */
  function computeHypoxicBurden(rows) {
    var burden = 0,
      measured = 0;
    for (var i = 0; i < rows.length; i++) {
      var v = rows[i].spo2;
      if (v == null || !isFinite(v)) continue;
      measured++;
      if (v < 94) burden += 94 - v;
    }
    if (!measured) return { total: null, rate: null, measuredSec: 0 };
    var durationHr = measured / 3600;
    var totalMin = +(burden / 60).toFixed(1);
    var rate = durationHr > 0 ? +(totalMin / durationHr).toFixed(1) : null;
    return { total: totalMin, rate: rate, measuredSec: measured };
  }

  // Motion Profile: divide night into 30-min windows, score each for motion %.
  // Restless window = any window where motion% >= 2.0.
  // Arousal index = % of total windows that are restless (0-100).
  /* MULTINIGHT-CORPUS-FINDINGS §3 — is the motion column STUCK (a writer/sensor fault) rather than
     reporting a genuinely restless night?

     The test is the LONGEST CONTIGUOUS RUN of non-zero samples, not the whole-night fraction, and
     the corpus is why. The fault is per-SOURCE, not per-night: on 2026-07-16/17/18 the capture
     host's live BLE stream wrote a motion field that never returned to zero, while the O2Ring's own
     onboard `.dat` backup for the SAME nights is 94–98 % zero. A folded night merges both, so its
     overall zero-fraction lands at a healthy-looking 50–63 % and any fraction test is blind to it.
     A run test is not, because it asks the question locally.

     The separation it gets is not marginal — measured over 13 consecutive capture nights:

         faulted (07-16 / 07-17 / 07-18):   110 min · 366 min · 302 min of unbroken movement
         every healthy night (07-19..28):     3 s –  13 s

     ~500x, with nothing in between. 10 minutes sits 46x above the worst healthy observation and 11x
     below the smallest fault, so the threshold is read off a gap rather than chosen. A sleeper who
     genuinely never stills for ten minutes does not then produce a night whose next-longest run is
     four seconds; the shape is a writer, not a body.

     This also catches 2026-07-18, which a whole-night fraction test cannot (18.7 % zero looks like a
     restless night by fraction, and is 302 minutes of impossible continuity by run).

     Non-finite/absent motion values break no run and start none: a file with no motion column is
     missing data, a different condition that already reads as zero motion downstream. */
  var MOTION_STUCK_RUN_SAMPLES = 600; // 10 min at the O2Ring's 1 Hz cadence

  /* THE ABSOLUTE RUN LENGTH MADE THE TEST STRUCTURALLY BLIND ON A SHORT RECORD (DEEP-AUDIT-V §2.3 F23).
     A fixed 600-sample bar cannot be cleared by a recording that HAS fewer than 600 samples, so a file
     whose motion column is stuck for its entire length was not condemned — and the not-condemned path
     then published exactly the numbers this detector exists to suppress. Measured on two REAL files
     from the same device on the same night, both 100 % unbroken non-zero motion:

         642 rows · longest run 642  →  stuck TRUE   →  motionPct null      (correctly condemned)
         592 rows · longest run 592  →  stuck false  →  motionPct 100       ← the same fault, published

     Fifty samples decided it. So the bar is now RELATIVE as well as absolute: a run that covers
     ~90 % of a short record is the same evidence as a 600-sample run in a long one — the signature is
     "unbroken continuity across the record", and on a short record the whole record IS the run.

     The 0.9 factor is read off the SAME measured gap the 600 came from, not chosen: every healthy
     night in the 13-night capture series tops out at 3–13 s of unbroken movement, so on a 592-sample
     record the relative bar sits at 533 — 41x above the worst healthy observation and still below the
     592 the fault produces. Nothing lands in between.

     `min()` is what keeps this EXPORT-INERT for real nights: for any record of ≥ 667 samples the
     relative bar is ≥ 600 and the absolute one governs unchanged, so every full night keeps its
     existing verdict byte-for-byte. Only records too short for the old test to work at all change.

     Below MOTION_STUCK_MIN_SAMPLES the question is genuinely unanswerable — a 30-sample record of
     continuous movement is a person moving, not a broken writer — so it returns `null` (indeterminate)
     rather than a `false` that would read as a clean bill of health. That is the §3a rule applied to a
     verdict instead of a series: not-measured is its own state, never the negative one.

     Non-finite/absent motion values still break no run and start none, and they are excluded from the
     record length the relative bar is computed against — a file with no motion column is missing data,
     which is a different condition handled at the parse boundary (F15). */
  var MOTION_STUCK_MIN_SAMPLES = 60; // 1 min — below this, continuity carries no information
  var MOTION_STUCK_RUN_FRAC = 0.9; // a run covering ~the whole short record is the same evidence
  /* ∅ OX-5 · A FROZEN SpO2 RUN STAYED IN THE MEASURED BASIS, AND NOTHING NAMED IT (Tern batch 168 F1,
     #12436). One frozen hour at 97 % halves `odi4.rate`, and two frozen hours at 88 % publish a T90
     fraction of 52 %. The census below measures the longest identical-SpO2 run and publishes it. Its
     seconds leave `nSpo2`, the ODI basis, the T90 fraction and the CT dwell exactly where they are.

     THE CORPUS DECIDED THE SHAPE, NOT A GUESS (decision #12624, accepted in #12625). Over 49 O2Ring
     CSV files of the primary checkout, 1 196 697 rows at 1 Hz, 59 675 identical-SpO2 runs: median 8 s,
     p90 39 s, p99 185 s, p99.9 988 s, longest 4524 s. 126 runs reach 600 s or more, and in every one
     of those 126 the PULSE lane still moves. 0 runs of this corpus freeze both lanes.

     So "SpO2 holds one value" is a healthy sleeper, and a detector keyed on it alone condemns 126
     legitimate stretches. The census therefore ANNOTATES and subtracts nothing. `spo2ColumnStuck`
     reads true only when the optical channel freezes AND the pulse lane it drives freezes with it
     over the same span, which is what a dead optical front end looks like. That arm fires on no night
     of this corpus by design: it names a shape nobody has measured yet, and it cuts nothing today.

     ABSENCE BREAKS A RUN. A run is a claim about ONE continuous measured stretch, so a null SpO2
     sample ends the run rather than bridging it (`_motionColumnStuck` bridges, because its question
     is unbroken movement across a record). An absent sample never enters `nMeasured` either.

     The bar is `min(absolute, frac × measured)` for the reason DEEP-AUDIT-V §2.3 F23 gives for the
     motion twin: a fixed 600-sample bar cannot be cleared by a record of fewer than 600 samples, so
     a wholly frozen short record would read clean. Under SPO2_STUCK_MIN_SAMPLES the question carries
     no information, and the census returns `null` — indeterminate, never a clean bill of health. */
  var SPO2_STUCK_RUN_SAMPLES = 600; // 10 min at the O2Ring's 1 Hz cadence — above p99.9 of the corpus
  var SPO2_STUCK_MIN_SAMPLES = 60; // 1 min — below this, an identical run carries no information
  var SPO2_STUCK_RUN_FRAC = 0.9; // a run covering ~the whole short record is the same evidence

  function _spo2RunCensus(rows) {
    if (!rows || !rows.length) return null;
    var nMeasured = 0,
      best = 0,
      bestStart = -1,
      bestEnd = -1,
      run = 0,
      runStart = -1,
      prev = null;
    /* Rows that are not in the file end a run, as rows with no reading do: nobody saw the value held. */
    var holeEnds = _spo2HoleEnds(rows),
      hole = 0;
    for (var i = 0; i < rows.length; i++) {
      var v = rows[i].spo2;
      if (v == null || !isFinite(v)) {
        run = 0;
        prev = null;
        continue;
      }
      if (holeEnds[hole] === i) {
        hole++;
        prev = null;
      }
      nMeasured++;
      if (prev !== null && v === prev) {
        run++;
      } else {
        run = 1;
        runStart = i;
      }
      prev = v;
      if (run > best) {
        best = run;
        bestStart = runStart;
        bestEnd = i;
      }
    }
    if (nMeasured < SPO2_STUCK_MIN_SAMPLES) return null; // indeterminate — too short to ask
    var bar = Math.min(SPO2_STUCK_RUN_SAMPLES, Math.ceil(SPO2_STUCK_RUN_FRAC * nMeasured));
    /* The SPAN is a measurement, so it is null when the rows carry no usable stamps — never a sample
       count standing in for seconds. */
    var _stampOf = function (idx) {
      if (idx < 0 || !rows[idx]) return null;
      var r = rows[idx];
      if (r.tMs != null && isFinite(r.tMs)) return r.tMs; // the canonical floating wall-clock ms
      if (r.t instanceof Date && isFinite(r.t.getTime())) return r.t.getTime();
      return null;
    };
    var sMs = _stampOf(bestStart);
    var eMs = _stampOf(bestEnd);
    var spanSec = sMs != null && eMs != null ? Math.round((eMs - sMs) / 1000) : null;
    /* The pulse question over the SAME span. Fewer than two measured pulse samples cannot answer it,
       so the answer is null and the refusal arm stays shut. */
    var pulseSeen = 0,
      pulseFirst = null,
      pulseMoved = false;
    for (var j = bestStart; j >= 0 && j <= bestEnd; j++) {
      var h = rows[j].hr;
      if (h == null || !isFinite(h)) continue;
      pulseSeen++;
      if (pulseFirst === null) pulseFirst = h;
      else if (h !== pulseFirst) pulseMoved = true;
    }
    var pulseFrozen = pulseSeen < 2 ? null : !pulseMoved;
    return {
      nMeasured: nMeasured,
      longestRunSamples: best,
      longestRunSec: spanSec,
      bar: bar,
      pulseSamplesOverRun: pulseSeen,
      pulseFrozenOverRun: pulseFrozen,
      stuck: best >= bar && pulseFrozen === true
    };
  }

  /* THE SAMPLE CENSUS OF THE SIGNAL-QUALITY TABLE (SIGNAL-QUALITY-TABLE-2026-11-14 §7), one pass over
     the WHOLE recording, before the settle cut. It counts and it changes nothing.

     · COVERAGE is readings against the instants the envelope holds at the median step. A stamp counts
       once, so a repeated row adds no coverage. A clock that runs backwards gives the envelope no
       length, so the share refuses (owner ruling 2026-09-17: a discontinuity refuses).
     · FLATLINE applies the fault rule this node already states for each channel. Pulse: a run of 30
       equal readings (`computeHRFlatlines`). SpO2: a run at the `_spo2RunCensus` bar over which the
       pulse holds one value too, because a healthy sleeper holds one SpO2 value for longer than that
       bar (126 such runs in the corpus that comment measures). A plateau with a moving pulse is
       counted beside the share and never in it. Motion: an unbroken NON-ZERO stretch at the
       `_motionColumnStuck` bar, because a resting ring reads 0. */
  var OXY_SQ_PULSE_RUN = 30;
  function oxySqCensus(rows) {
    var KEYS = ['spo2', 'hr', 'motion'];
    var n = rows ? rows.length : 0;
    var steps = [],
      prevT = null,
      firstT = null,
      lastT = null,
      stamps = 0,
      backwards = false,
      i;
    var fin = function (v) {
      return typeof v === 'number' && isFinite(v);
    };
    var ch = {};
    KEYS.forEach(function (k) {
      ch[k] = { samples: 0, atStamp: 0, flatSamples: 0, flatRuns: 0, plateauSamples: 0, plateauRuns: 0, undecidedRuns: 0, bar: null };
    });
    var seenAt = { spo2: null, hr: null, motion: null };
    for (i = 0; i < n; i++) {
      var r = rows[i];
      var t = r && fin(r.tMs) ? r.tMs : null;
      if (t != null) {
        if (firstT == null) firstT = t;
        if (prevT != null) {
          if (t < prevT) backwards = true;
          else if (t > prevT) {
            steps.push(t - prevT);
            stamps++;
          }
        } else stamps++;
        prevT = t;
        lastT = t;
      }
      for (var ki = 0; ki < 3; ki++) {
        var key = KEYS[ki];
        if (!r || !fin(r[key])) continue;
        ch[key].samples++;
        if (t != null && seenAt[key] !== t) {
          ch[key].atStamp++;
          seenAt[key] = t;
        }
      }
    }
    steps.sort(function (a, b) {
      return a - b;
    });
    var stepMs = steps.length ? steps[steps.length >> 1] : null;
    var expected = stepMs && !backwards ? Math.round((lastT - firstT) / stepMs) + 1 : null;
    var run = { s: -1, v: null };
    /* One closed run of equal SpO2 or pulse readings, rows `a` to `b`. */
    function closeEqual(key, a, b) {
      var len = b - a + 1;
      if (a < 0 || len < ch[key].bar) return;
      if (key === 'hr') {
        ch.hr.flatRuns++;
        ch.hr.flatSamples += len;
        return;
      }
      var first = null,
        seen = 0,
        moved = false;
      for (var j = a; j <= b; j++) {
        var h = rows[j].hr;
        if (!fin(h)) continue;
        seen++;
        if (first === null) first = h;
        else if (h !== first) moved = true;
      }
      if (seen < 2) ch.spo2.undecidedRuns++;
      else if (moved) {
        ch.spo2.plateauRuns++;
        ch.spo2.plateauSamples += len;
      } else {
        ch.spo2.flatRuns++;
        ch.spo2.flatSamples += len;
      }
    }
    ch.hr.bar = OXY_SQ_PULSE_RUN;
    ch.spo2.bar = Math.min(SPO2_STUCK_RUN_SAMPLES, Math.ceil(SPO2_STUCK_RUN_FRAC * ch.spo2.samples));
    ch.motion.bar = Math.min(MOTION_STUCK_RUN_SAMPLES, Math.ceil(MOTION_STUCK_RUN_FRAC * ch.motion.samples));
    ['spo2', 'hr'].forEach(function (key) {
      run.s = -1;
      run.v = null;
      for (i = 0; i < n; i++) {
        var v = rows[i] ? rows[i][key] : null;
        if (run.s >= 0 && v === run.v) continue;
        if (run.s >= 0) closeEqual(key, run.s, i - 1);
        run.s = fin(v) ? i : -1;
        run.v = fin(v) ? v : null;
      }
      if (run.s >= 0) closeEqual(key, run.s, n - 1);
    });
    var mo = 0;
    function closeMotion() {
      if (mo > 0 && mo >= ch.motion.bar) {
        ch.motion.flatRuns++;
        ch.motion.flatSamples += mo;
      }
      mo = 0;
    }
    for (i = 0; i < n; i++) {
      var m = rows[i] ? rows[i].motion : null;
      if (!fin(m)) continue; // an unread cell bridges, as it does in `_motionColumnStuck`
      if (m === 0) closeMotion();
      else mo++;
    }
    closeMotion();
    return {
      rows: n,
      stamps: stamps,
      stepSec: stepMs ? stepMs / 1000 : null,
      expected: expected,
      spanMs: firstT != null && !backwards ? lastT - firstT : null,
      backwards: backwards,
      minSamples: SPO2_STUCK_MIN_SAMPLES,
      channels: ch
    };
  }

  function _motionColumnStuck(rows) {
    if (!rows || !rows.length) return false;
    var run = 0,
      nFinite = 0,
      best = 0;
    for (var i = 0; i < rows.length; i++) {
      var m = rows[i].motion;
      if (m == null || !isFinite(m)) continue;
      nFinite++;
      if (m === 0) {
        run = 0;
        continue;
      }
      if (++run > best) best = run;
    }
    if (nFinite < MOTION_STUCK_MIN_SAMPLES) return null; // indeterminate — too short to ask
    var bar = Math.min(MOTION_STUCK_RUN_SAMPLES, Math.ceil(MOTION_STUCK_RUN_FRAC * nFinite));
    return best >= bar;
  }

  function computeMotionProfile(rows) {
    var WIN = 1800,
      windows = [],
      n = rows.length,
      i = 0;
    while (i < n) {
      var sl = rows.slice(i, Math.min(i + WIN, n));
      /* API sweep F010 — the share and its weight count read cells only, as computeStats.motionPct
         does. An unread cell is not a still one; a window with none read has no share. */
      var rd = sl.filter(function (r) {
        return r.motion != null && isFinite(r.motion);
      });
      var mc = rd.filter(function (r) {
        return r.motion > 0;
      }).length;
      windows.push({
        start: pad(rows[i].t.getUTCHours()) + ':' + pad(rows[i].t.getUTCMinutes()),
        motionPct: rd.length ? +((mc / rd.length) * 100).toFixed(1) : null,
        samples: sl.length,
        read: rd.length
      });
      i += WIN;
    }
    // v15: weight by sample count so partial last window doesn't over-inflate arousal index
    var totalSamples = windows.reduce(function (s, w) {
      return s + w.read;
    }, 0);
    var isRestless = function (w) {
      return w.motionPct != null && w.motionPct >= 2.0;
    };
    var restlessSamples = windows.filter(isRestless).reduce(function (s, w) {
      return s + w.read;
    }, 0);
    var restless = windows.filter(isRestless).length;
    var arousalIndex = totalSamples > 0 ? +((restlessSamples / totalSamples) * 100).toFixed(0) : null;
    return { windows: windows, restlessWindows: restless, arousalIndex: arousalIndex, totalWindows: windows.length };
  }

  // Sleep Stability Score: composite 0-100 (higher = better).
  // Weighted across 6 components. Single integrative index for quick trending.
  function computeSleepStabilityScore(stats, hrv, osc, hb) {
    // ∅ ABSENCE-SURVEY cba3361dfcfd: spo2Std is null below two measured samples, and `(2.0 - null) / 1.5`
    // clamped to a PERFECT 100. Dropped and renormalised like s2 and s3.
    var s1 = stats.spo2Std == null ? null : Math.max(0, Math.min(100, Math.round(((2.0 - stats.spo2Std) / 1.5) * 100)));
    // HR-floor subscore is null when HR is UNMEASURABLE (computeHRV → null on <120 motion-free,
    // non-artifact samples). Seeding a neutral 50 here (the old behavior) FABRICATED absence — it
    // fed a fixed 5-point contribution and exported as a real subscore, differing from a genuinely
    // poor-but-measured floor (0 pts) by up to 5 score points. Instead drop it and renormalize the
    // remaining 0.9 of weight to 1.0 so the score reflects only the components actually measured,
    // and surface hrFloor=null so the absence is visible (gate on inputs PRESENT, never seed one).
    /* §∅ s2field · THE GUARD TESTED THE PARENT OBJECT, AND ITS FIVE SIBLINGS TEST THE FIELD.
       `70 - null` is `70`, so `(70 - null) / 18 * 100` is 389 and the clamp published a PERFECT
       HR-floor subscore of 100 over a floor nobody measured. The note directly above states the rule
       this line meant to follow — gate on inputs PRESENT, never seed one — and `s1`, `s3`, `s4`, `s5`
       and `s6` each test their own field. The `isFinite` arm is part of the same guard: a non-finite
       floor makes the subscore NaN, which `!= null` keeps, so one NaN poisons the whole score.
       LATENT, NOT REACHABLE at the time of this change, and I state that rather than claim a live
       fabrication. The one caller is `processNight`, which passes `computeHRV(rows)`. That function
       refuses under 120 rows carrying a finite `hr` and takes the floor from the sorted array, so a
       present `hrv` always carries a finite floor. The arm is ONE PRODUCER CHANGE FROM LIVE: the §∅
       block at `computeHRNoctDip` records `hrv.hrFloor` becoming reachable as null when #2937 stopped
       the JSONL re-load synthesising a 0, and that re-load writes `hrFloor: null` into a PRESENT
       `hrv` object — this exact shape. The renormaliser below drops a null component, so the night
       scores on what it measured. */
    var s2 = hrv == null || hrv.hrFloor == null || !isFinite(hrv.hrFloor) ? null : Math.max(0, Math.min(100, Math.round(((70 - hrv.hrFloor) / 18) * 100)));
    /* §3 — the motion subscore inherits s2's rule, and must: `stats.motionPct` is now null on a
       faulted motion column, and `(2.0 - null)/1.8` is 1.11 → clamps to a PERFECT 100. A stuck
       sensor would have scored the night's stillness top marks, which is the same fabricated-absence
       bug the note above s2 exists to prevent. Drop the component instead. */
    var s3 = stats.motionPct == null ? null : Math.max(0, Math.min(100, Math.round(((2.0 - stats.motionPct) / 1.8) * 100)));
    /* ∅ residue 2026-11-08-sleep-stability-s4-reads-a-null-episode-count-as-perfect: `(20 - null) / 20`
       is a PERFECT 100, so an absent episode count scored the best periodic-breathing subscore. The
       sole caller passes a finite count today; the guard matches s1, s3, s5 and s6. */
    var s4 = osc == null || osc.episodeCount == null ? null : Math.max(0, Math.min(100, Math.round(((20 - osc.episodeCount) / 20) * 100)));
    /* ∅ ABSENCE-SURVEY 19200c666fc3 — THE CONSUMER HALF OF A FINDING THE DRAIN COUNTS AS FIXED.
       That digest nulls `hb.rate` at the producer, and the drain ledger reads `fixed`. This line then
       read the null as the BEST hypoxic burden the scale can express, so the night still scored on a
       number nobody measured. `hb.rate` is null when no second carried a measured SpO2, and
       `(15 - null) / 15` is a PERFECT 100 — absence scores the best hypoxic-burden subscore the
       scale can express. s1, s2, s3 and s6 each carry this guard already; s5 was the one component
       missed. The renormalizer below drops a null component, so the night scores on what it
       measured. */
    var s5 = hb == null || hb.rate == null ? null : Math.max(0, Math.min(100, Math.round(((15 - hb.rate) / 15) * 100)));
    // ∅ ABSENCE-SURVEY 131d841e27b4: t95pct is null with no measured SpO2, and `(20 - null) / 20` is a perfect 100.
    var s6 = stats.t95pct == null ? null : Math.max(0, Math.min(100, Math.round(((20 - stats.t95pct) / 20) * 100)));
    /* Renormalize over the components actually MEASURED, generalizing the s2-only branch this
       replaces. Arithmetically identical where it applied — with nothing null the divisor is 1.0,
       with only s2 null it is 0.9 — so no existing export moves. */
    var _parts = [
      [s1, 0.2],
      [s2, 0.1],
      [s3, 0.15],
      [s4, 0.2],
      [s5, 0.2],
      [s6, 0.15]
    ].filter(function (p) {
      return p[0] != null;
    });
    var _wSum = _parts.reduce(function (a, p) {
      return a + /** @type {number} */ (p[1]);
    }, 0);
    /* §∅ — A NIGHT WITH NO MEASURED COMPONENT GETS NO SCORE AND NO GRADE. `_parts` is empty when all
       six subscores are null, and `0 / 0` is NaN: `Math.round(NaN)` stays NaN, `NaN >= 80` and
       `NaN >= 60` are both false, so the night graded "Poor" on a value that is not a number.
       `oxydex-render.js` guards the KPI with `score != null`, which NaN passes, so it drew
       "NaN/100". A refusal names its reason (§🧾). `reason` is null whenever a score was produced, so
       the key is unconditional, and the `sleepStability` export projection reads only `score`,
       `grade` and `components`, so no export byte moves on a measured night. */
    if (!_parts.length)
      return {
        score: null,
        grade: null,
        gradeClass: null,
        reason: 'no-measured-component',
        wMeasured: 0,
        components: { spo2Stab: s1, hrFloor: s2, motion: s3, pb: s4, hypoxicBurden: s5, t95: s6 }
      };
    var score = Math.round(
      _parts.reduce(function (a, p) {
        return a + /** @type {number} */ (p[0]) * /** @type {number} */ (p[1]);
      }, 0) / _wSum
    );
    /* JAY-OXY-3 — a night with no SpO2 scored 100 "Good" on the motion and the pulse floor, a quarter of
       the scale. The value stays with its basis (`wMeasured`); under half of the weight it gets no word. */
    var graded = _wSum >= 0.5;
    var grade = !graded ? null : score >= 80 ? 'Good' : score >= 60 ? 'Fair' : 'Poor';
    var gradeClass = !graded ? 'neutral' : score >= 80 ? 'good' : score >= 60 ? 'warn' : 'bad';
    /* §∅ — REDUCED COVERAGE ANNOTATES, so the score carries the weight it was measured over (owner
       ruling 2026-09-17). A night with no SpO2 but a measured motion column scores on s3 ALONE and
       reads 100 "Good", and every input it used was measured, so refusing would be wrong — but
       `wMeasured: 0.15` is what tells a reader the 100 rests on a seventh of the scale. A
       reader-facing coverage floor is a separate decision, and this field is what one would read. */
    return {
      score: score,
      grade: grade,
      gradeClass: gradeClass,
      reason: null,
      wMeasured: +_wSum.toFixed(4),
      components: { spo2Stab: s1, hrFloor: s2, motion: s3, pb: s4, hypoxicBurden: s5, t95: s6 }
    };
  }

  // ═══════════════════════════════════════════
  // v18 — EXTENDED ANALYSIS FUNCTIONS
  // ═══════════════════════════════════════════

  /* ════ OXIMETER SELF-GATE · Part A (self-gate-and-consequence-corroboration) ══
   A desaturation coincident with the oximeter's OWN perfusion/pulse-signal
   collapse, or with non-physiologic fall kinetics, is an optical/mechanical
   artifact — not blood. Decided LOCALLY on one device (no network, no headcount
   vote). MIRROR this routine verbatim in cpapdex-dsp.js — like parseTimestamp,
   do not extract a shared util; the two nodes ship independently and must each
   stand alone. See OXIMETER-SELFGATE-AND-CONSEQUENCE-COROBORATION.md Part A.

   A real desat glides down over 10–40 s with the pulse STILL VALID (often rising);
   a probe squeeze cliffs in 1–2 s and the pulse signal craters at the same instant
   (the optical path is occluded so BOTH channels die together). selfGateDesat
   annotates the SAME event:  .artifact (bool) · .reason ('perfusion-collapse' |
   'nonphysiologic-kinetics') · .sqi (0.2 when artifact, for effConf = conf×sqi).
   Artifact desats are EXCLUDED from ODI and NOT emitted as ganglior_events. */
  var SELFGATE = {
    WIN_SEC: 10, // ± window (s) around the desat onset at 1 Hz
    PULSE_MIN: 30,
    PULSE_MAX: 220, // physiologic pulse-rate band (bpm)
    PULSE_VALID_FLOOR: 0.5, // <50% valid pulse in the window ⇒ perfusion collapse
    FALL_RATE_MAX: 1.5, // %/s — a real systemic desat falls over tens of s
    EDGE_PULSE_DROP: 40 // bpm step at the SpO2 edge that mirrors it (occlusion)
  };
  function selfGateDesat(desat, pulseSeries, spo2Series, fallSec) {
    if (!desat) return desat;
    var onset = desat.onset != null ? desat.onset : desat.startIdx;
    var nadir = desat.nadirIdx != null ? desat.nadirIdx : onset;
    var endIdx = desat.endIdx != null ? desat.endIdx : nadir;
    desat.artifact = false;
    if (onset == null) return desat;
    /* No pulse series leaves the two pulse tests with no verdict. The fall-rate test reads SpO2 only,
       so it still runs (Tern #24884). */
    if (!pulseSeries) pulseSeries = [];
    var W = SELFGATE.WIN_SEC,
      N = pulseSeries.length;
    var lo = Math.max(0, onset - W),
      hi = Math.min(N - 1, (endIdx != null ? endIdx : nadir) + W);
    // (1) perfusion: fraction of the window with a present, in-band pulse
    /* A2 (Tern #11983) — only a row whose SpO2 was MEASURED belongs to the pulse window. A row the oximeter
       never wrote has no pulse verdict to judge, so a 60 s gap used to read as 60 s of dead pulse and
       dropped the event as `perfusion-collapse`. The absent rows are counted beside the window. With no
       measured row at all there is no verdict: `pulseValid` is null and the perfusion test does not fire. */
    var valid = 0,
      tot = 0,
      spo2Absent = 0,
      pulseAbsent = 0;
    var haveS = !!(spo2Series && spo2Series.length);
    for (var i = lo; i <= hi; i++) {
      if (haveS) {
        var sv = spo2Series[i];
        if (sv == null || !isFinite(sv)) {
          spo2Absent++;
          continue;
        }
      }
      var p = pulseSeries[i];
      /* 🔴 ∅ (OX-3, Tern batch 168 F2) — A ROW WHOSE PULSE WAS NEVER MEASURED IS NOT A DEAD
         PULSE. It used to enter `tot` and fail the in-band test, so `pulseValid` read 0 and the
         floor test below stamped EVERY real desaturation `perfusion-collapse`. A three-column CSV
         with the header `Time,Oxygen Level,Motion` published `odi4 0`, `odi4.rate 0`,
         `artifactExcluded 12` and `minSpo2 94` from 88, over a night that held 12 desaturations.
         A2 (#11983) fixed the SpO₂ half of this same sum; this is the pulse half.
         The denominator now counts the rows that CARRY a pulse, and the absent ones are published
         beside it. With no measured pulse in the window `tot` is 0, so `pulseValid` is null and the
         perfusion test does not fire — the same no-verdict arm the empty-series guard above takes.
         The CPAPDex mirror fixed this exact shape and recorded the cost: an all-zero pulse lane made
         every genuine desaturation `perfusion-collapse` and published `ODI 0.00`. */
      if (p == null || !isFinite(p)) {
        pulseAbsent++;
        continue;
      }
      tot++;
      if (p >= SELFGATE.PULSE_MIN && p <= SELFGATE.PULSE_MAX) valid++;
    }
    var pulseValid = tot > 0 ? valid / tot : null;
    // (2) kinetics: steepest fall over two seconds, halved, on the leading edge (%/s, 1 Hz)
    /* ODI-K (2026-12-21-oxydex-kinetics-gate-below-spo2-resolution) — an oximeter writes whole
       percent. A true 1 %/s glide therefore reads a single 2 % step now and then, which the old
       one-second difference read as 2 %/s and dropped as `nonphysiologic-kinetics`. Over two
       seconds a true rate r reads at most ceil(2r), so a rate of 1.5 %/s or less reads 1.5 or
       less and passes. A clean 3 % cliff in one second also reads 1.5 and passes: that boundary
       is chosen and pinned by a named test. A 4 % cliff reads 2 and is still dropped. */
    var fallRate = null; // stays null when no pair of samples was measured: no verdict, not a rate of 0
    if (spo2Series && spo2Series.length) {
      var a = Math.max(2, onset - 3),
        b = Math.min(spo2Series.length - 1, nadir);
      for (var k = a; k <= b; k++) {
        /* A1 (Tern #11983) — a pair with an absent END has no fall. `97 - null` is 97 and read as a
           97 %/s cliff, which dropped a real desaturation. The middle sample is not read, so an
           absent middle row does not stop a fall between two present ends. */
        var s0 = spo2Series[k - 2],
          s1 = spo2Series[k];
        if (s0 == null || s1 == null || !isFinite(s0) || !isFinite(s1)) continue;
        /* A row that the file does NOT HAVE puts more time between two neighbours, and a held row hides the
           time of its step. The fall is divided by the time that it took. To leave such a pair out let a
           sensor cliff through whenever a row at its edge was gone (Tern #29014, #29020). */
        var d = (s0 - s1) / (fallSec ? fallSec[k] : 2);
        fallRate = fallRate === null ? Math.max(0, d) : Math.max(fallRate, d);
      }
    } else if (desat.depth != null && desat.duration) {
      fallRate = desat.depth / Math.max(1, desat.duration);
    }
    // (3) edge collapse: pulse craters / goes invalid EXACTLY at the SpO2 edge
    var edgeCollapse = false;
    if (nadir != null && nadir < N) {
      var pBefore = pulseSeries[Math.max(0, onset - 2)];
      var pAt = pulseSeries[Math.min(N - 1, nadir)];
      var beforeOk = pBefore != null && isFinite(pBefore) && pBefore >= SELFGATE.PULSE_MIN && pBefore <= SELFGATE.PULSE_MAX;
      /* ∅ (OX-3) — an ABSENT pulse at the edge is no verdict, so it cannot be the bad half of a
         collapse. `pAt == null` used to read as `atBad`, which turned one unwritten row at the
         nadir into an optical occlusion. A MEASURED out-of-band pulse, and a measured 40 bpm step,
         still stamp the collapse. */
      var atMeasured = pAt != null && isFinite(pAt);
      var atBad = atMeasured && (pAt < SELFGATE.PULSE_MIN || pAt > SELFGATE.PULSE_MAX || (beforeOk && pBefore - pAt >= SELFGATE.EDGE_PULSE_DROP));
      edgeCollapse = beforeOk && atBad;
    }
    if (fallRate != null && fallRate > SELFGATE.FALL_RATE_MAX) {
      desat.artifact = true;
      desat.reason = 'nonphysiologic-kinetics';
      desat.sqi = 0.2;
    } else if ((pulseValid != null && pulseValid < SELFGATE.PULSE_VALID_FLOOR) || edgeCollapse) {
      desat.artifact = true;
      desat.reason = 'perfusion-collapse';
      desat.sqi = 0.2;
    }
    desat.fallRate = fallRate != null ? +fallRate.toFixed(3) : null;
    desat.pulseValid = pulseValid != null ? +pulseValid.toFixed(2) : null;
    if (spo2Absent > 0) desat.pulseWindowSpo2Absent = spo2Absent;
    /* ∅ (OX-3) — published only when it fires, so a healthy night's export is byte-identical.
       `pulseLaneAbsent` is the window's own token: it says the perfusion test had nothing to read,
       which `pulseValid: null` alone cannot separate from a window the gate never entered. */
    if (pulseAbsent > 0) desat.pulseWindowPulseAbsent = pulseAbsent;
    if (tot === 0 && pulseAbsent > 0) desat.pulseLaneAbsent = true;
    return desat;
  }

  /* ODI-3 ARTIFACT SELF-GATE (DEEP-AUDIT FINDING 1 — the ODI-3 THRESHOLD family was inflated by
     artifacts). `selfGateDesat` flags probe-squeeze / finger-off artifact desats and `processNight`
     subtracts them from ODI-4 (via desat.artifactCount) — but the drop:3 family re-detected the raw
     signal with NO gate: odi3 (detectODI), hypoxicLoad, pRED3p, dip3Rate, and ahiKulkas (via
     odi3Rate). A ≥4% drop IS a ≥3% drop, so every artifact removed from ODI-4 SURVIVED in the ODI-3
     superset (~2.4× inflation). This wrapper runs the SAME tested SELFGATE kinetics/perfusion verdict
     on the drop:3 detections and drops the flagged artifacts, so the whole ODI-3 family inherits the
     identical exclusion ODI-4 already trusts. desat.events CANNOT be reused here — those are the
     drop:4 set. Returns the SURVIVING (non-artifact) events. With no pulse series the fall-rate
     test alone judges them, because it reads SpO2 only (Tern #24884). */
  /* THE GATE JUDGES EACH STRETCH, NOT THE FIRST EDGE OF THE EVENT (Tern #29220, #29255). An event of the
     level close can hold more than one stretch of 10 s. One fast fall at its start took the whole event
     out, with each slow fall behind it. It is an artifact only when no stretch passes. Else it goes from
     the start of the first stretch that passes to the end of the last one. A stretch that does not pass
     sets no lowest point, and its seconds stay in the duration when it lies between two that pass. Moves
     `e` to that event, removes `stretches`, and returns the verdict. */
  function gateStretches(e, pulseSeries, spo2, fallSec) {
    var each = /** @type {any} */ (e).stretches;
    delete (/** @type {any} */ (e).stretches);
    var verdicts = (each ? each.list : [e]).map(function (c) {
      return selfGateDesat({ onset: c.startIdx, nadirIdx: c.nadirIdx, endIdx: c.endIdx }, pulseSeries, spo2, fallSec);
    });
    var passes = verdicts.map(function (v) {
      return !v.artifact;
    });
    var out = verdicts[Math.max(0, passes.indexOf(true))];
    if (each && passes.indexOf(true) >= 0 && passes.indexOf(false) >= 0) Object.assign(e, each.eventOf(passes));
    delete out.nadirIdx;
    delete out.endIdx;
    return out;
  }
  /* How many events the self-gate left out, and how many of them for the speed of the fall. The gate
     assumes that a fast fall is not real, so each surface names the count and the reason. */
  function leftOutCounts(events) {
    var out = { n: 0, fast: 0 };
    events.forEach(function (e) {
      if (!e.artifact) return;
      out.n++;
      if (e.reason === 'nonphysiologic-kinetics') out.fast++;
    });
    return out;
  }
  function detectDesatEventsGated(spo2, opts, pulseSeries, fallSec) {
    var events = detectDesatEvents(spo2, opts);
    var gated = events.filter(function (e) {
      Object.assign(e, gateStretches(e, pulseSeries, spo2, fallSec));
      return !(/** @type {any} */ (e).artifact);
    });
    /** @type {any} */ (gated).leftOut = leftOutCounts(events);
    /** @type {any} */ (gated).levelChangeCount = /** @type {any} */ (events).levelChangeCount;
    return gated;
  }

  // 1. DESATURATION PROFILE — 8 SpO2-derived metrics
  function computeDesaturationProfile(rows, tIdx, odi4, blArr, odiDrop) {
    // §∅: the measured series — absences are null, and every aggregate below
    // skips them explicitly (null is not 0).
    var spo2 = measuredSpO2(rows);
    var n = spo2.length,
      _WIN = 300;

    // Delta-index (SpO2 instability): mean |diff of consecutive 12s means|
    // (12 s windows with no measured sample contribute no mean)
    var means12 = [];
    var winIdx = [];
    for (var i = 0; i + 12 <= n; i += 12) {
      var s = 0,
        c = 0;
      for (var j = i; j < i + 12; j++) {
        if (spo2[j] != null) {
          s += spo2[j];
          c++;
        }
      }
      if (c > 0) {
        means12.push(s / c);
        winIdx.push(i / 12);
      }
    }
    // Item 2: only ADJACENT windows (positions differ by exactly 1) form a valid pair.
    // A missing 12s window breaks adjacency — its neighbors are not bridged.
    var deltaIndex = null;
    var pairCount = 0;
    var deltaSum = 0;
    for (var i = 1; i < means12.length; i++) {
      if (winIdx[i] - winIdx[i - 1] === 1) {
        deltaSum += Math.abs(means12[i] - means12[i - 1]);
        pairCount++;
      }
    }
    // Unmeasured when too few valid adjacent pairs exist (need at least 1 pair).
    if (pairCount > 0) deltaIndex = +(deltaSum / pairCount).toFixed(3);

    // SpO2 CoV (%), over MEASURED samples only
    if (!n) return null;
    var measured = spo2.filter(function (v) {
      return v != null;
    });
    if (!measured.length) return null;
    var meanSpo2 =
      measured.reduce(function (a, b) {
        return a + b;
      }, 0) / measured.length;
    var spo2CoV = meanSpo2 > 0 ? +((stdDev(measured) / meanSpo2) * 100).toFixed(2) : 0;

    // AUC-90 (hypoxic burden below 90%) — absent seconds contribute nothing
    // (`null < 90` is TRUE; `90 - null` is 90, so without the guard a dropout
    // fabricates maximal burden)
    var auc90 = 0;
    for (var i = 0; i < n; i++) {
      if (spo2[i] != null && spo2[i] < 90) auc90 += 90 - spo2[i];
    }
    var durationHr = measured.length / 3600;
    var auc90Total = +(auc90 / 60).toFixed(1);
    var auc90Rate = durationHr > 0 ? +(auc90Total / durationHr).toFixed(2) : 0;

    // Nadir Duration Profile + ODI-4 Recovery Time. DEX-EVENT-UNIFY-FOLLOWUPS §1: route
    // through the ONE canonical primitive (trailing-p90 CEILING baseline + simple re-rise
    // close, exitPct === ODI_DROP) so this family scores the SAME event set as the headline
    // ODI-4 (detectODI) — nadir.count now agrees with ODI-4 by construction instead of
    // drifting on a private trailing-MEAN loop. The recovery look-forward (secs back to the
    // onset baseline − 1) + the oximeter self-gate are preserved on top of the shared set.
    var _nadirRaw = detectDesatEvents(spo2, { dropPct: _odiDropOf(odiDrop), exitPct: _odiDropOf(odiDrop), blArr: blArr });
    var levelChangeCount = /** @type {any} */ (_nadirRaw).levelChangeCount;
    var _stamped = _oxyStampsMove(rows);
    /* The gate can move the start of an event, so it runs before the map below reads the start. */
    var fallSec = _oxyFallSec(rows);
    var pulseSeries = rows.map(function (r) {
      return r.hr;
    });
    var _verdicts = _nadirRaw.map(function (e) {
      return gateStretches(e, pulseSeries, spo2, fallSec);
    });
    var nadirEvents = _nadirRaw.map(function (e) {
      /* METRIC AUDIT D9 — this map dropped the gap facts of the detector, so each exported event said
         "unknown". The detector counts the rows with no reading. A second with no ROW is in the stamps
         alone. When the stamps cannot tell, a found gap is still true and "no gap" is not claimed. */
      var hole = _oxyHoleSec(rows, _stamped, e.startIdx, e.endIdx),
        missing = hole == null ? e.missingSec || null : e.missingSec + hole;
      /* §∅ — AN IN-BAND SENTINEL THE FILE ITSELF READS TWO OPPOSITE WAYS. When the look-forward
         window expires without SpO2 returning to baseline-1, recovery was NOT OBSERVED — but `0`
         is a legal recovery time, so `meanRecovery` averaged it in as "recovered instantly" (and
         `nadirRecov` is goodDirection:'down', so that is the FLATTERING direction), while
         `oxyDesatConf` twenty lines down reads the SAME 0 as "no clean recovery" and withholds its
         bonus. One value, two contradictory meanings, in one file — which is the argument for the
         sentinel being the defect rather than its handling. Null is out of band and cannot be read
         either way by accident. */
      var recov = null;
      for (var k = e.endIdx; k < Math.min(e.endIdx + 120, n); k++) {
        if (spo2[k] >= e.baseline - 1) {
          recov = k - e.endIdx;
          break;
        }
      }
      return {
        depth: e.depth,
        duration: e.durationSec,
        recovery: recov,
        startIdx: e.startIdx,
        nadirIdx: e.nadirIdx,
        endIdx: e.endIdx,
        nadir: e.nadir,
        hasGap: missing == null ? null : missing > 0,
        missingSec: missing,
        recoverySlope: recov != null && recov > 0 ? +((e.baseline - e.nadir) / recov).toFixed(3) : null
      };
    });
    // ── OXIMETER SELF-GATE (Part A): flag optical/mechanical-artifact desats so
    //    they are excluded from ODI and never emitted as ganglior_events. `events`
    //    below carries only the SURVIVING (non-artifact) desats, so every
    //    downstream consumer (O2HR efficiency, nadir trend, IEI, recovery-CV, the
    //    Integrator's event synthesis) inherits the exclusion automatically;
    //    `eventsAll` retains the flagged set for the UI (shown struck-through). ──
    nadirEvents.forEach(function (ev, i) {
      Object.assign(ev, _verdicts[i]);
    });
    var artifactCount = nadirEvents.filter(function (e) {
      return /** @type {any} */ (e).artifact;
    }).length;
    var realEvents = nadirEvents.filter(function (e) {
      return !(/** @type {any} */ (e).artifact);
    });
    /* §∅ — the mean is over the events that RECOVERED, and the count of them is published beside it.
       Averaging the unobserved ones in as 0 dragged the night toward "recovers instantly"; leaving
       them null without filtering would have been worse still, because `s + null` coerces to `s`
       and the divisor would have kept counting them (the same coercion that made a 7-night SpO2
       window read 83 % in #2941). Reduced coverage ANNOTATES (§∅ 2026-09-17): these are real events
       whose recovery was not seen, not missing measurements, so the subset mean is meaningful — but
       only beside its denominator. No event recovered ⇒ null, never 0. */
    var recoveredSecs = [];
    for (var _re = 0; _re < realEvents.length; _re++) {
      var _rv = realEvents[_re].recovery;
      if (_rv != null && isFinite(_rv)) recoveredSecs.push(_rv);
    }
    var meanRecovery = recoveredSecs.length
      ? +(
          recoveredSecs.reduce(function (s, v) {
            return s + v;
          }, 0) / recoveredSecs.length
        ).toFixed(0)
      : null;
    /* §∅ — A MEAN OVER ZERO EVENTS IS NOT ZERO; IT IS UNMEASURED. These two answered 0, and the
       published `nadir.meanDepth` / `nadir.meanDuration` then read as "the average desaturation
       dropped 0 % for 0 s" on a night with no desaturation at all — the CSV printed both under their
       headers. The sibling `meanRecovery` two lines up already refuses with null for exactly this
       case, and the render gates the whole pair on `nadir.count > 0`; only the export did not say
       so. `count: 0` stays a measured zero, because the night did measure and found none. */
    var meanDepth = realEvents.length
      ? +(
          realEvents.reduce(function (s, e) {
            return s + e.depth;
          }, 0) / realEvents.length
        ).toFixed(1)
      : null;
    var meanDuration = realEvents.length
      ? +(
          realEvents.reduce(function (s, e) {
            return s + e.duration;
          }, 0) / realEvents.length
        ).toFixed(0)
      : null;

    // SpO2 Dip Rate ≥3%/hr — DEX-EVENT-UNIFY-FOLLOWUPS §1: from the ONE canonical
    // primitive (ODI-3 threshold, simple re-rise close, no min-length gate so every
    // distinct ≥3% dip counts), not the removed private trailing-MEAN loop.
    // FINDING 1: gate the ≥3% dip count on the artifact self-gate (pulseSeries built above at the
    // profile's self-gate step) so dip3Rate inherits the same exclusion as ODI-4 — an artifact
    // desat is a ≥3% dip too, and was surviving here at the drop:3 threshold.
    var dip3Count = detectDesatEventsGated(spo2, { dropPct: 3, exitPct: 3, minSec: 0, blArr: blArr, twoSides: false }, pulseSeries, fallSec).length;
    var lookedHr = _oxyLookedSec(rows).sec / 3600;
    var dip3Rate = lookedHr > 0 ? +(dip3Count / lookedHr).toFixed(1) : 0;

    /* CLOCK: stamp each event with the REAL wall-clock time of its own row (DEEP-AUDIT-2026-07-11 §8).
       parseCSV DROPS rows (out-of-band values, unparsable stamps — the device's '- -' no-reading is
       NO LONGER dropped: since 2026-10-11 it is carried with `spo2`/`hr` null, §∅), so a row
       INDEX is not a second-offset — yet both consumers rebuilt event time from the index and disagreed
       with each other AND with the row's own parsed stamp: oxydex-dsp's bus export used t0 + idx·dt (a
       uniform stretch that smears a dropout evenly across the night) and oxydex-fusion used t0 + idx·1000
       (hard-coded 1 Hz). On a real lossy night the worst desat landed 422 s / 849 s from its true time —
       against a coincidence gate of LEAD 15 s / TRAIL 60 s, so desat↔surge corroboration was noise.
       rows[idx].tMs is the honest value and was already sitting right here. */
    var _stampEvent = function (e) {
      var r0 = rows[e.startIdx],
        rN = rows[e.nadirIdx],
        rE = rows[e.endIdx];
      e.tMs = rN && rN.tMs != null ? rN.tMs : null; // the nadir IS the event's instant
      e.startTMs = r0 && r0.tMs != null ? r0.tMs : null;
      e.endTMs = rE && rE.tMs != null ? rE.tMs : null;
      return e;
    };
    realEvents.forEach(_stampEvent);
    nadirEvents.forEach(_stampEvent);

    return {
      deltaIndex: deltaIndex,
      spo2CoV: spo2CoV,
      auc90Total: auc90Total,
      auc90Rate: auc90Rate,
      /* §∅ — `recoveredCount` is meanRecovery's DENOMINATOR, published beside it: a mean over 2 of
         11 events is a different statement from a mean over 11, and without the count a reader
         cannot tell them apart. */
      nadir: { count: realEvents.length, recoveredCount: recoveredSecs.length, meanDepth: meanDepth, meanDuration: meanDuration, meanRecovery: meanRecovery },
      events: realEvents, // SURVIVING desats only — feeds O2HR efficiency, nadir trend, IEI, recovery-CV, Integrator emit
      eventsAll: nadirEvents, // full set incl. self-gated artifacts (UI shows artifacts struck-through with .reason)
      artifactCount: artifactCount,
      levelChangeCount: levelChangeCount, // DESAT-SIDES — removed as a change of level, not as artifacts
      dip3Rate: dip3Rate
    };
  }

  // OXYDEX-NADIR-HONESTY (RUNAWAY-FIX-FOLLOWUPS §1/§2): a physiologically-plausible nadir for the
  // headline minSpo2 / SPO2_CRITICAL_DIP / "nadir SpO₂ N%" impression. The raw Math.min can be a single-
  // second instrument dropout or the sensor's opening settling ramp — either fabricates a scary nadir.
  // Excludes samples that are (a) INSIDE a self-gated ARTIFACT desaturation (desat.eventsAll[].artifact —
  // the SAME tested SELFGATE kinetics/perfusion verdict the ODI already trusts: deep, fast cliffs where
  // the pulse craters), or (b) part of an OPENING settling RAMP (SpO2 starts ≤ NADIR_RAMP_START_MAX and
  // climbs to ≥ NADIR_RAMP_RECOVER within NADIR_RAMP_MAX_SEC, starting at/near its own min — the gradual
  // sibling of the frozen placeholder that trimSensorWarmup already removes). NOT deletion: rows are
  // untouched (the trace + ODI + every other metric are unaffected); ONLY the nadir STATISTIC skips the
  // excluded samples. Returns { min, excluded }. Never masks everything (falls back to rawMin) — an honest
  // low is preserved, we only drop the physiologically-impossible ones. The SpO2 twin of the parent's HR bound.
  function computeGatedNadir(rows, desat, rawMin) {
    var n = rows.length;
    if (!n) return { min: rawMin, excluded: 0 };
    var masked = new Uint8Array(n),
      ex = 0,
      i;
    // (a) self-gated ARTIFACT desaturations — mask each flagged event's [startIdx, endIdx]
    var ev = desat && desat.eventsAll ? desat.eventsAll : [];
    for (var e = 0; e < ev.length; e++) {
      if (!ev[e].artifact) continue;
      var a = ev[e].startIdx != null ? ev[e].startIdx : ev[e].nadirIdx;
      if (a == null) continue;
      var b = ev[e].endIdx != null ? ev[e].endIdx : ev[e].nadirIdx;
      a = Math.max(0, a | 0);
      b = Math.min(n - 1, (b != null ? b : a) | 0);
      for (i = a; i <= b; i++) {
        if (!masked[i]) {
          masked[i] = 1;
          ex++;
        }
      }
    }
    // (b) opening perfusion-settling ramp
    /* 🔴 `null <= 88` IS TRUE, so a night whose first second was not read used to TRIGGER the
       perfusion-settling ramp, and the walk below (`spo2 < 94`) then stepped through every subsequent
       hole and masked them all. A ramp is a measured climb; an unread first second is not one. */
    if (_has(rows[0].spo2) && rows[0].spo2 <= CFG.NADIR_RAMP_START_MAX) {
      /* NADIR_RAMP_MAX_SEC is a DURATION, so the window is ELAPSED TIME on `tMs` from the first sample,
         never a count of array positions (120 positions is 120 s only for a dense 1 Hz series: a gappy,
         resampled or sparse-rate night masked the wrong stretch). A sample whose stamp is unreadable is
         outside the window (unknown elapsed time is not evidence it was inside). Only a series whose
         FIRST row carries no stamp at all falls back to the nominal 1 Hz position count. */
      var t0Ramp = rows[0].tMs,
        timed = t0Ramp != null && isFinite(t0Ramp),
        winMs = CFG.NADIR_RAMP_MAX_SEC * 1000,
        inWin = function (j) {
          if (!timed) return j < CFG.NADIR_RAMP_MAX_SEC;
          var tj = rows[j].tMs;
          return tj != null && isFinite(tj) && tj - t0Ramp >= 0 && tj - t0Ramp < winMs;
        },
        k = 0;
      // The walk STOPS at a hole rather than stepping through it: the ramp is the stretch observed to
      // be climbing, and an unread second is not evidence that it had not recovered yet.
      while (k < n && inWin(k) && _has(rows[k].spo2) && rows[k].spo2 < CFG.NADIR_RAMP_RECOVER) k++;
      if (k > 0 && k < n && inWin(k)) {
        // reached a normal plateau within the window
        var openMin = rows[0].spo2; // require the region to START at (near) its own min
        for (var j = 1; j < k; j++) if (rows[j].spo2 < openMin) openMin = rows[j].spo2; // = a climb, not a dip after a normal start
        if (rows[0].spo2 <= openMin + 1) {
          for (i = 0; i < k; i++) {
            if (!masked[i]) {
              masked[i] = 1;
              ex++;
            }
          }
        }
      }
    }
    var mn = Infinity;
    for (i = 0; i < n; i++) {
      if (masked[i]) continue;
      /* §∅ · AN ABSENT SAMPLE IS NOT A LOW. `null < Infinity` is TRUE, so one absence made `mn` null
         — and the guard below did not catch it because the GLOBAL `isFinite(null)` is TRUE (it
         coerces null to 0; `Number.isFinite(null)` is false). The night then published
         `minSpo2: null` over a real nadir of 88, measured by the fuzz harness. */
      if (rows[i].spo2 == null) continue;
      if (rows[i].spo2 < mn) mn = rows[i].spo2;
    }
    // `Number.isFinite`, not the global: the global coerces, which is how null passed this guard.
    if (!Number.isFinite(mn)) return { min: rawMin, excluded: 0 }; // never mask the whole night
    return { min: mn, excluded: ex };
  }

  // 2. HR PROFILE — 5 HR-derived metrics
  function computeHRProfile(rows) {
    var clean = rows.filter(function (r) {
      return r.motion === 0 && !r.hrArtifact;
    });
    var n = clean.length;
    if (n < 120) return null;
    var hrs = clean.map(function (r) {
      return r.hr;
    });
    /* ∅ — the span is the clean row count; the coverage is how many of those rows carry a pulse.
       Below the same 120-sample floor the night has no HR profile to publish, so the whole object
       refuses rather than returning five zeros. The array stays POSITIONAL: every window below is a
       stretch of TIME, and compacting the absences out would slide later samples into earlier
       windows. */
    var covered = _countPresent(hrs);
    if (covered < 120) return null;

    // Pulse, end minus start: mean(last 60min) - mean(first 60min). No sign of it is good (#25122, card 3).
    var first60 = hrs.slice(0, Math.min(3600, n));
    var last60 = hrs.slice(Math.max(0, n - 3600));
    var mFirst = _avgPresent(first60),
      mLast = _avgPresent(last60);
    // Either end unmeasured leaves no difference to take — not a difference of zero.
    var circadianScore = mFirst && mLast ? +(mLast.mean - mFirst.mean).toFixed(2) : null;

    // HR Deceleration Capacity: max 60-min rolling mean, then find deepest subsequent drop
    var WIN60 = 3600;
    var rollingMeans = [];
    for (var i = 0; i + WIN60 <= n; i += 60) {
      // An hour with no measured pulse contributes no mean, so it cannot be the peak or the trough.
      var rm = _avgPresent(hrs.slice(i, i + WIN60));
      if (rm) rollingMeans.push(rm.mean);
    }
    var decCapacity = rollingMeans.length > 1 ? 0 : null;
    if (rollingMeans.length > 1) {
      var peakMean = maxOf(rollingMeans);
      var minAfterPeak = peakMean;
      var pastPeak = false;
      for (var i = 0; i < rollingMeans.length; i++) {
        if (rollingMeans[i] === peakMean) pastPeak = true;
        if (pastPeak && rollingMeans[i] < minAfterPeak) minAfterPeak = rollingMeans[i];
      }
      decCapacity = +(peakMean - minAfterPeak).toFixed(2);
    }

    // Approximate Entropy (ApEn) m=2, r=0.2*SD — use subsample for speed
    var step = Math.max(1, Math.ceil(hrs.length / 300));
    var sub = hrs.filter(function (_, i) {
      return i % step === 0;
    }); // cap at ~300 samples for ApEn O(n²)
    var subN = sub.length;
    var sdSub = _sdPresent(sub);
    /* ∅ — a TEMPLATE THAT SPANS AN ABSENT SAMPLE IS NOT A TEMPLATE. ApEn compares m-long runs of
       CONSECUTIVE samples, so a run holding an absence was never observed: `Math.abs(x - null)`
       reads the gap as a distance to zero and makes every such pair look maximally dissimilar.
       Dropping the absent members instead would join samples that are not neighbours. So the
       templates are enumerated positionally and a run with any absent member is skipped, which
       leaves ApEn an estimate over the OBSERVED runs. */
    var apEn = null;
    function _tmplOk(m, i) {
      for (var k = 0; k < m; k++) if (!_has(sub[i + k])) return false;
      return true;
    }
    if (subN >= 20 && sdSub != null && sdSub > 0) {
      var r = 0.2 * sdSub;
      function phi(m) {
        // ApEn phi(m): (1/N) × Σ log(Ci/N) — correct mean-of-logs formula
        // (v22.15 fix: previous version used log(sum/N) = log-of-mean, biasing values low)
        var idx = [];
        for (var t = 0; t + m <= subN; t++) if (_tmplOk(m, t)) idx.push(t);
        var N = idx.length;
        // Fewer than 20 observed runs at this embedding is an underpowered entropy, not a zero.
        if (N < 20) return null;
        var logSum = 0;
        for (var i = 0; i < N; i++) {
          var ci = 0;
          for (var j = 0; j < N; j++) {
            var maxDiff = 0;
            for (var k = 0; k < m; k++) maxDiff = Math.max(maxDiff, Math.abs(sub[idx[i] + k] - sub[idx[j] + k]));
            if (maxDiff <= r) ci++;
          }
          if (ci > 0) logSum += Math.log(ci / N);
        }
        return logSum / N;
      }
      var p2 = phi(2),
        p3 = phi(3);
      if (p2 != null && p3 != null) apEn = +(p2 - p3).toFixed(4);
    }

    // Bradycardia Events: HR < 40 for ≥10 consecutive clean samples
    var bradyCount = 0,
      bradyRun = 0;
    clean.forEach(function (r) {
      /* 🔴 §∅ — `null < 40` IS TRUE, so ten consecutive ABSENT seconds manufactured a bradycardia
         event. Latent until #3408 carried the device's `'- -'` rows; live from the moment it merged.
         An absence BREAKS the run rather than being skipped: the event is defined as ≥10 CONSECUTIVE
         low samples, and a gap means the run was not observed to continue — the owner's ruling that a
         discontinuity refuses while reduced coverage annotates. Skipping would silently join two
         separate runs across a dropout and invent a longer one. */
      if (r.hr == null || !isFinite(r.hr)) {
        bradyRun = 0;
        return;
      }
      if (r.hr < 40) {
        bradyRun++;
        if (bradyRun === 10) bradyCount++;
      } else bradyRun = 0;
    });

    // Tachycardia Events: HR > 100 without motion for ≥10 consecutive samples
    var tachyCount = 0,
      tachyRun = 0;
    clean.forEach(function (r) {
      /* The tachycardia counter was NOT fabricating — `null > 100` is false, so an absence already
         reset the run — but it reset it by ACCIDENT of the coercion direction. Stated explicitly so
         the two counters read the same way and neither depends on which side of the comparison the
         coercion happens to fall. */
      if (r.hr == null || !isFinite(r.hr)) {
        tachyRun = 0;
        return;
      }
      if (r.hr > 100) {
        tachyRun++;
        if (tachyRun === 10) tachyCount++;
      } else tachyRun = 0;
    });

    return {
      circadianScore: circadianScore,
      decCapacity: decCapacity,
      apEn: apEn,
      bradyCount: bradyCount,
      tachyCount: tachyCount,
      hrCoveredN: covered,
      hrSpanN: n
    };
  }

  // 3. MOTION / SLEEP QUALITY — 3 motion-derived metrics
  function computeMotionSleep(rows) {
    var n = rows.length;
    /* ∅ a row whose motion was never read is neither still nor moving: the denominator is the READ
       rows, as in computeStats.motionPct, and none read leaves no share at all. */
    var _motionRead = function (r) {
      return r.motion != null && isFinite(r.motion);
    };
    var readCount = rows.filter(_motionRead).length;

    // Sleep Efficiency: % of read rows with motion = 0
    var quietCount = rows.filter(function (r) {
      return r.motion === 0;
    }).length;
    var sleepEff = readCount ? +((quietCount / readCount) * 100).toFixed(1) : null;

    // WASO Proxy: 5-min windows after first 30 min where motion >5% of the window's read rows
    // ∅ a window with no read row is not assessed, so it is neither a WASO window nor a quiet one
    var wasoWindows = 0,
      wasoAssessed = 0,
      WIN5 = 300;
    for (var i = 1800; i + WIN5 <= n; i += WIN5) {
      var sl = rows.slice(i, i + WIN5);
      var rd = sl.filter(_motionRead).length;
      if (!rd) continue;
      wasoAssessed++;
      var mc = sl.filter(function (r) {
        return r.motion > 0;
      }).length;
      if (mc / rd > 0.05) wasoWindows++;
    }
    var totalPostOnset = wasoAssessed;
    // ∅ under ~35 min no post-onset window exists — a share of nothing is not 0 % awake (cf. autoArousalIdx)
    var wasoPct = totalPostOnset > 0 ? +((wasoWindows / totalPostOnset) * 100).toFixed(0) : null;

    // Positional Shifts: motion bursts that last >60 consecutive seconds
    var posShifts = 0,
      shiftRun = 0;
    rows.forEach(function (r) {
      if (r.motion > 0) {
        shiftRun++;
        if (shiftRun === 61) posShifts++;
      } else shiftRun = 0;
    });

    return { sleepEff: sleepEff, wasoWindows: wasoWindows, wasoPct: wasoPct, posShifts: posShifts };
  }

  /* Why each cross-night metric of a night is absent, keyed by the metric id of `oxydex-cross.js`, or null when
     all seven have a value. Each cause is the refusal of the builder that wrote the null: no measured SpO₂ or
     pulse sample, under 60 measured seconds for the ODI, no usable motion column, no component for the NSI,
     and no recorded minutes for the PB index. An absent value whose cause is none of these gets no reason. */
  function oxyAbsentReasons(n) {
    var st = n.stats || {},
      out = {},
      noSpo2 = st.spo2MeasuredSec === 0;
    if (!n.odi4 || n.odi4.rate == null) {
      if (noSpo2) out.odi4 = 'no-measured-spo2';
      else if (st.spo2MeasuredSec < 60) out.odi4 = 'under-60-measured-seconds';
    }
    if (st.meanSpo2 == null && noSpo2) out.meanSpo2 = 'no-measured-spo2';
    if (st.t90pct == null && noSpo2) out.t90 = 'no-measured-spo2';
    if (n.comp && n.comp.nsi == null && n.comp.nsiComponents === 0) out.nsi = 'no-measured-component';
    if ((!n.motSleep || n.motSleep.sleepEff == null) && n.sleepWakeReason) out.sleepEff = n.sleepWakeReason;
    if (st.meanHr == null) out.meanHr = 'no-measured-pulse';
    var min = st.recordedMin != null ? st.recordedMin : st.durationMin;
    if (n.osc && n.osc.episodeCount == null) {
      if (noSpo2) out.pbIndex = 'no-measured-spo2';
    } else if (n.osc && !(min > 0)) out.pbIndex = 'no-recorded-minutes';
    return Object.keys(out).length ? out : null;
  }

  // 4. CROSS-SIGNAL — 4 combined SpO2+HR metrics
  function computeCrossSignal(rows, osc, spikes, odi4, durationHr) {
    var n = rows.length;

    // Autonomic Arousal Index: (HR spikes + ODI-4 events) / durationHr
    /* §∅ — AN UNKNOWN DURATION IS NOT A QUIET NIGHT. This read `: 0`, so a recording whose duration
       could not be established published an arousal index of 0 — in range, indistinguishable from a
       genuinely calm night, and feeding a `HIGH_AROUSAL_IDX` flag that keys off `>= 5` and a
       user-visible `AAI` metric graded `heuristic`. A rate whose denominator is unknown is not a
       small rate; it is not a rate. */
    // ∅ and a refused ODI-4 count sums as 0 here, so the index counted the spikes alone and said
    // nothing about having lost its other term.
    var autoArousalIdx = durationHr > 0 && spikes && odi4 && _has(odi4.count) ? +((spikes.length + odi4.count) / durationHr).toFixed(1) : null;

    // Cardiorespiratory Coupling: Pearson r of SpO2 and HR 5-min rolling means
    var WIN5 = 300,
      spo2Means = [],
      hrMeans = [];
    for (var i = 0; i + WIN5 <= n; i += WIN5) {
      /* §∅ a window's mean is over the samples that EXIST. The old sum read an absent second as a
         saturation of 0 AND a pulse of 0 over a fixed 300, so a dropout pulled both series down together
         and manufactured the coupling this index measures: r −0.08 read +0.86 over one 60 s hole in ten
         minutes (Muse hunt A-27). A window enters the pair list when both channels reach the 60-sample
         support `computeRollingMetrics` requires of this column. */
      var sl = rows.slice(i, i + WIN5);
      var _wS = _avgPresent(
        sl.map(function (r) {
          return r.spo2;
        })
      );
      var _wH = _avgPresent(
        sl.map(function (r) {
          return r.hr;
        })
      );
      if (!_wS || !_wH || _wS.n < 60 || _wH.n < 60) continue;
      spo2Means.push(_wS.mean);
      hrMeans.push(_wH.mean);
    }
    /* NOT COMPUTABLE IS `null`, NEVER 0 (DEEP-AUDIT-V §2.3 F22). `crcIdx` is a CORRELATION, so 0 is a
       real, meaningful reading — "SpO₂ and HR are uncoupled" — and it is also the value this variable
       held whenever the correlation was never computed at all: fewer than four 5-minute windows (any
       recording under ~20 min), or a degenerate window set with zero variance in either series.
       Its consumer reads `crcIdx < 0.2` as the Cheyne-Stokes "low cardiorespiratory coupling"
       criterion (:1507), so an un-computed 0 satisfied it and pushed `csScore` to 1 →
       **"Cheyne-Stokes: Possible"** into `summary.ranked` at warn severity, on every short recording.
       Measured on a real O2Ring night truncated in place:
           5 min / 15 min / 19 min → crcIdx 0      → csScore 1 → "Cheyne-Stokes · Possible"  ← fabricated
           25 min                  → crcIdx −0.177 → a real measurement that legitimately qualifies
       Note the consumer guard at :1507 was ALREADY `crcIdx != null && crcIdx < 0.2` — it was written
       expecting an honest null that the producer never emitted. This makes the producer keep that
       promise; :1507 needs no change. */
    var crcIdx = null;
    if (spo2Means.length > 3) {
      var ms = avg(spo2Means),
        mh = avg(hrMeans);
      var num = 0,
        ds = 0,
        dh = 0;
      for (var i = 0; i < spo2Means.length; i++) {
        num += (spo2Means[i] - ms) * (hrMeans[i] - mh);
        ds += (spo2Means[i] - ms) * (spo2Means[i] - ms);
        dh += (hrMeans[i] - mh) * (hrMeans[i] - mh);
      }
      // Zero variance in either series ⇒ the correlation is UNDEFINED, not zero (same rule as above).
      crcIdx = ds > 0 && dh > 0 ? +(num / Math.sqrt(ds * dh)).toFixed(3) : null;
    }

    // SpO2-HR Divergence: PB windows with mean SpO2 drop but no spike within ±120s
    var divergeCount = spikes ? 0 : null; // with no pulse nobody looked for a spike, so no episode is unmatched
    if (spikes && osc && osc.episodeCount > 0) {
      // Proxy: PB episodes without a matching HR spike nearby (2 spikes per episode assumed)
      // Note: this is an approximation; true divergence requires timestamp alignment
      var coveredEpisodes = Math.min(spikes.length * 2, osc.episodeCount);
      divergeCount = Math.max(0, osc.episodeCount - coveredEpisodes);
    }
    /* API sweep F011 — a share over no oscillation episode is unmeasured, not 0 %. */
    var divergePct = divergeCount != null && osc && osc.episodeCount > 0 ? +((divergeCount / osc.episodeCount) * 100).toFixed(0) : null;

    // HR Recovery after PB: mean HR slope in 5min post each osc first/last window
    // Simplified: compare mean HR in windows adjacent to osc episodes using stats only
    // (full implementation requires cross-referencing osc timestamps with HR array)
    var hrRecovery = null; // reserved for future implementation requiring timestamp alignment

    return {
      autoArousalIdx: autoArousalIdx,
      crcIdx: crcIdx,
      divergeCount: divergeCount,
      divergePct: divergePct,
      ...(divergePct == null ? { divergePctReason: spikes ? 'no oscillation episode' : 'no pulse' } : {}),
      hrRecovery: hrRecovery
    };
  }

  // ═══════════════════════════════════════════
  // v19 — ADVANCED ANALYSIS FUNCTIONS
  // ═══════════════════════════════════════════

  // 5. Extended SpO2 metrics (WtDSI, IQR, conditional mean, nadir histogram)
  function computeSpO2Advanced(rows, blArr, odiDrop) {
    // §∅: measured series — absences are null, skipped explicitly below
    var spo2 = measuredSpO2(rows);
    var n = spo2.length,
      _WIN = 300;
    if (n < 60) return null;
    var measured = spo2.filter(function (v) {
      return v != null;
    });
    var m = measured.length;
    if (m < 60) return null;

    // Nadir events from the ONE shared ODI-4 detector (ceiling baseline). §3 close-mode: ODI-4 entry +
    // anti-chatter HYSTERESIS close (no exitPct) — WtDSI is a SATELLITE stat, not the simple-close
    // headline count. §1: shared p90-ceiling blArr threaded. DEX-EVENT-UNIFY-FOLLOWUPS-II.
    // `nadir` is the ABSOLUTE SpO₂ floor of the event and is carried because nadirBins is keyed by
    // absolute level (above91/b90_91/…). It used to be dropped here, which forced the histogram to
    // bin on `depth` under absolute-level key names — see the nadirBins comment below.
    var nadirEvents = detectDesatEvents(spo2, { dropPct: _odiDropOf(odiDrop), blArr: blArr }).map(function (e) {
      return { depth: e.depth, duration: e.durationSec, nadir: e.nadir };
    });

    // WtDSI: Σ(depth² × duration) / measuredTime
    var wtdsi = 0;
    nadirEvents.forEach(function (e) {
      wtdsi += e.depth * e.depth * e.duration;
    });
    wtdsi = m > 0 ? +(wtdsi / m).toFixed(3) : 0;

    // SpO2 IQR (p75 - p25), over measured samples only
    var sorted = measured.slice().sort(function (a, b) {
      return a - b;
    });
    var p25 = sorted[Math.floor(m * 0.25)];
    var p75 = sorted[Math.floor(m * 0.75)];
    var iqr = +(p75 - p25).toFixed(1);

    // Conditional mean SpO2 below 94% (measured samples only — `null < 94` is TRUE)
    var belowSamples = measured.filter(function (v) {
      return v < 94;
    });
    var condMean =
      belowSamples.length > 0
        ? +(
            belowSamples.reduce(function (a, b) {
              return a + b;
            }, 0) / belowSamples.length
          ).toFixed(2)
        : null;
    /* §∅ · THE DENOMINATOR IS THE MEASURED COUNT, not the sample count. The numerator was fixed to
       read `measured` and this line was left on `n`, so every absent second inflated the denominator
       and the percentage UNDER-reported: measured by the fuzz harness at 3.3 % against a true 5.4 %
       on a night with ~350 absences. A ratio is only honest when both halves count the same
       population — fixing one half of a fraction is not fixing the fraction. `m` is
       `measured.length`; `condPctN` discloses it, so reduced COVERAGE annotates. */
    var condPct = m > 0 ? +((belowSamples.length / m) * 100).toFixed(1) : null;
    var condPctN = m;

    // Nadir histogram — binned on the ABSOLUTE SpO₂ floor each event reached, which is what the key
    // names (above91 / b90_91 / b88_89 / b85_87 / below85) assert. It previously binned on `depth`
    // (the DROP in points) against thresholds 4/6/9/12 — a proxy that only lines up with the labels
    // when the baseline happens to sit near 95 %. On the real 2026-07-19 night that proxy reported
    // `b88_89: 4` while the lowest SpO₂ all night was 91 %, i.e. it claimed hypoxemia that never
    // happened. Bins tile the whole range so every event lands in exactly one.
    var bins = { above91: 0, b90_91: 0, b88_89: 0, b85_87: 0, below85: 0 };
    nadirEvents.forEach(function (e) {
      var nad = e.nadir;
      if (!isFinite(nad)) return; // no floor recorded → cannot claim a level; never guess one
      if (nad > 91) bins.above91++;
      else if (nad >= 90) bins.b90_91++;
      else if (nad >= 88) bins.b88_89++;
      else if (nad >= 85) bins.b85_87++;
      else bins.below85++;
    });

    return { wtdsi: wtdsi, spo2IQR: iqr, condMeanBelow94: condMean, condPctBelow94: condPct, condPctN: condPctN, nadirBins: bins };
  }

  // 6. Extended HR metrics (RMSSD proxy, IQR, PB contrast)
  function computeHRAdvanced(rows, osc) {
    // ∅ an absent HR is not a sample — the computeHRV filter, ported: `60 - null` is 60 and `a + null` is a
    var _ci = _hrCleanWithIdx(rows, function (r) {
      return r.motion === 0 && !r.hrArtifact && r.hr != null && isFinite(r.hr);
    });
    var clean = _ci.clean;
    if (clean.length < 60) return null;
    var hrs = clean.map(function (r) {
      return r.hr;
    });
    var n = hrs.length;

    /* RMSSD proxy (1Hz): sqrt(mean of squared successive differences).
       ∅ Only pairs the ROW STREAM holds one cadence apart count — the filter above removes motion,
       artifact and heart-rate-less rows, and two survivors on either side of a removed stretch are not
       a successive pair (`_hrSuccessivePairs`). No qualifying pair leaves the metric unmeasured, so it
       answers null; the former `: 0` published a floor as a measurement. */
    var _ss = _hrPairsOf(rows, clean, _ci.idx, null);
    var rmssd = _ss.pairs ? +Math.sqrt(_ss.sumSq / _ss.pairs).toFixed(2) : null;

    // HR IQR
    var sortedHR = hrs.slice().sort(function (a, b) {
      return a - b;
    });
    var hrP25 = sortedHR[Math.floor(n * 0.25)];
    var hrP75 = sortedHR[Math.floor(n * 0.75)];
    var hrIQR = hrP75 - hrP25;

    // Mean HR during PB windows vs non-PB windows
    // Use 5-min (300s) windows — flag oscillation windows vs non
    var WIN5 = CFG.OSC_WINDOW_SEC,
      totalRows = rows.length;
    var pbWinMeans = [],
      nonPbWinMeans = [];
    for (var i = 0; i + WIN5 <= totalRows; i += WIN5) {
      var sl = rows.slice(i, i + WIN5);
      var spo2Vals = sl.map(function (r) {
        return r.spo2;
      });
      var hrVals = sl
        .filter(function (r) {
          return r.motion === 0 && r.hr != null && isFinite(r.hr);
        })
        .map(function (r) {
          return r.hr;
        });
      if (!hrVals.length) continue;
      // Count crossings of CFG.SPO2_OSC_THRESHOLD in this window (single source: CFG)
      /* ∅ `null >= 95` is false, so an absent second read as "below" and a hole counted two
         crossings. Only a measured second takes part; `above` keeps the side last measured, as in
         computePBmetrics, and is seeded by the window's first measured second. */
      var crossings = 0,
        above = null;
      for (var j = 0; j < spo2Vals.length; j++) {
        if (!_has(spo2Vals[j])) continue;
        var nowAbove = spo2Vals[j] >= CFG.SPO2_OSC_THRESHOLD;
        if (above !== null && nowAbove !== above) crossings++;
        above = nowAbove;
      }
      var meanHRwin = avg(hrVals);
      if (crossings >= CFG.OSC_FLAG_CROSSINGS) pbWinMeans.push(meanHRwin);
      else nonPbWinMeans.push(meanHRwin);
    }
    var meanHRpb = pbWinMeans.length ? +avg(pbWinMeans).toFixed(1) : null;
    var meanHRnonPb = nonPbWinMeans.length ? +avg(nonPbWinMeans).toFixed(1) : null;
    var hrPbContrast = meanHRpb && meanHRnonPb ? +(meanHRpb - meanHRnonPb).toFixed(1) : null;

    // `hrPairs` is the population of `rmssd`; the other fields read the whole filtered series
    return { rmssd: rmssd, hrIQR: hrIQR, meanHRpb: meanHRpb, meanHRnonPb: meanHRnonPb, hrPbContrast: hrPbContrast, hrPairs: _ss.pairs };
  }

  // 7. Composite/coupling metrics
  function computeComposite(rows, spikes, desat, cross, motSleep, durationHr) {
    var spo2 = rows.map(function (r) {
      return r.spo2;
    });
    var _n = rows.length;
    var _WIN = 300;

    // Oxygen Desat Arousal Coupling Score: % of ODI-4 nadirs followed by HR rise ≥8bpm within 60s
    var nadirEvents = desat ? desat.nadir.count : 0;
    var coupledCount = 0;
    if (nadirEvents > 0 && spikes && spikes.length > 0) {
      // proxy: if spike count ≥ 30% of nadir events → coupling present
      coupledCount = Math.min(spikes.length, nadirEvents);
    }
    // With no nadirs the ratio is 0/0 — UNDEFINED, not 0 %. A literal 0 rendered as a real
    // measurement ("Coupling 0 %", red) on a night that simply had nothing to couple; the
    // renderer's own guard (oxydex-render.js `cp.couplingScore != null`) was already written
    // expecting null. DEEP-AUDIT §18.
    var couplingScore = spikes && nadirEvents > 0 ? +((coupledCount / nadirEvents) * 100).toFixed(0) : null;

    // Sleep Fragmentation Index: (WASO + HR spikes + osc episodes) / hr
    /* ∅ motSleep is null when the motion column is absent or stuck: the WASO term was never measured,
       so a spikes-only rate is not this composite. sfi refuses and `sfiReason` names the missing term. */
    var wasoWin = motSleep ? motSleep.wasoWindows : null;
    // Use only ODI-4 events (not autoArousalIdx which already includes spikes → avoids double-count)
    /* §∅ — a fragmentation RATE with no duration to divide by is undefined, not zero. `sfi` is a
       per-hour rate and 0/hr is the healthiest possible reading. */
    var sfi = wasoWin != null && spikes && durationHr > 0 ? +((wasoWin + spikes.length) / durationHr).toFixed(1) : null;

    // Nocturnal Stress Index (0-100): normalized composite
    // Components: dip3Rate (flag >5), hbRate (flag >5), t95pct (flag >15), AAI (flag >5)
    /* §∅ — NSI AVERAGED FOUR TERMS AND SILENTLY SUBSTITUTED 0 FOR EACH ONE IT COULD NOT COMPUTE.
       `nsi` is goodDirection:'down', so every absent component pulled the score toward the BEST
       value: a night with none of them measured scored 0 — "no nocturnal stress" — and rendered
       green at four sites. `couplingScore` fifteen lines above already refuses for exactly this
       reason and says so ("UNDEFINED, not 0 %… the renderer's own guard was already written
       expecting null"); these four are the siblings that pass never reached.
       ⚠️ The `aai` line carried a comment naming the trap — "`Math.min(null / 5, 1)` is 0, not
       absent" — and then wrote `: 0` anyway, which is the same fabrication one step later. Catching
       a coercion is not the same as refusing.
       The t95 term also counted an ABSENT second as desaturated: `null < 95` is true and `n` was the
       row count, the defect #2943 fixed in computeTIndex and computeHypoxicBurden and did not reach
       here. It now measures over the measured seconds.
       Reduced coverage ANNOTATES (§∅ 2026-09-17): NSI is the mean of the components that EXIST, and
       `nsiComponents` publishes how many that was — a mean of two terms is a different statement
       from a mean of four. No component ⇒ null, never 0. */
    var dip3 = desat && desat.dip3Rate != null ? Math.min(desat.dip3Rate / 5, 1) : null;
    var hbR = desat && desat.auc90Rate != null ? Math.min(desat.auc90Rate / 2, 1) : null; // AUC-90 flag >2
    var _measured = [];
    for (var _s9 = 0; _s9 < spo2.length; _s9++) {
      if (spo2[_s9] != null && isFinite(spo2[_s9])) _measured.push(spo2[_s9]);
    }
    var below95 = _measured.filter(function (v) {
      return v < 95;
    }).length;
    var t95 = _measured.length ? Math.min(((below95 / _measured.length) * 100) / 15, 1) : null;
    var aai = cross && cross.autoArousalIdx != null ? Math.min(cross.autoArousalIdx / 5, 1) : null;
    var _terms = [];
    var _cand = [dip3, hbR, t95, aai];
    for (var _t9 = 0; _t9 < _cand.length; _t9++) {
      var _tv = _cand[_t9];
      if (_tv != null && isFinite(_tv)) _terms.push(_tv);
    }
    var _tsum = 0;
    for (var _u9 = 0; _u9 < _terms.length; _u9++) _tsum += _terms[_u9];
    var nsi = _terms.length ? +((_tsum / _terms.length) * 100).toFixed(0) : null;

    var _comp = { couplingScore: couplingScore, sfi: sfi, nsi: nsi, nsiComponents: _terms.length };
    // Conditional, so a night with a usable motion column exports byte-identically
    if (wasoWin == null) _comp.sfiReason = 'motion-unusable';
    else if (!spikes) _comp.sfiReason = 'pulse-not-measured';
    return _comp;
  }

  // 8. Linear regression helper (for multi-night trend slope)
  function linReg(xsOrVals, ys) {
    var xs;
    if (ys === undefined) {
      xs = xsOrVals.map(function (_, i) {
        return i;
      });
      ys = xsOrVals;
    } else {
      xs = xsOrVals;
    }
    var n = xs.length;
    /* ∅ ABSENCE IS NULL. This returned `{ slope: 0, r2: 0, intercept: 0 }` under one point, which
       reads as a MEASURED flat trend with no scatter, and the consumer below it drew a direction word
       off that zero. It also tested no member for presence, so one absent y summed as a zero and
       tilted a real-looking slope. A fit over fewer than two measured points is a DISCONTINUITY and
       it refuses (owner ruling 2026-09-17). `linReg` is on the export surface, so the presence test
       covers a caller outside this file as well as the three inside it. */
    if (n < 2) return null;
    for (var pi = 0; pi < n; pi++) {
      if (!_has(xs[pi]) || !_has(ys[pi])) return null;
    }
    var sx = 0,
      sy = 0,
      sxx = 0,
      sxy = 0;
    for (var i = 0; i < n; i++) {
      sx += xs[i];
      sy += ys[i];
      sxx += xs[i] * xs[i];
      sxy += xs[i] * ys[i];
    }
    var denom = n * sxx - sx * sx;
    /* ∅ a zero denominator means every x holds ONE value, so no line is determined. The old arm
       published a slope of 0 against it, and `ys[0] || 0` turned a legitimate first y of 0 into a
       fabricated intercept. */
    if (denom === 0) return null;
    var slope = denom ? (n * sxy - sx * sy) / denom : 0;
    var intercept = n > 0 ? (sy - slope * sx) / n : 0;
    var ssTot = 0,
      ssRes = 0,
      yMean = n > 0 ? sy / n : 0;
    for (var i = 0; i < n; i++) {
      ssTot += (ys[i] - yMean) * (ys[i] - yMean);
      ssRes += (ys[i] - (intercept + slope * xs[i])) * (ys[i] - (intercept + slope * xs[i]));
    }
    return { slope: isFinite(slope) ? +slope.toFixed(4) : 0, intercept: isFinite(intercept) ? +intercept.toFixed(4) : 0, r2: ssTot > 0 ? +(1 - ssRes / ssTot).toFixed(3) : 0 };
  }

  // ═══════════════════════════════════════════════════════════════════
  // v20.6 NEW METRICS A–O (18 functions, ~30 new scalar output fields)
  // ═══════════════════════════════════════════════════════════════════

  // ── A. SpO2 Baseline Drift ────────────────────────────────────────
  function computeSpO2Drift(rows) {
    var n = rows.length;
    if (n < 600) return null;
    var WIN = 300;
    /* ∅ a window mean needs measured samples. DRIFT_MIN_COVERED is a pre-stated engineering floor
       at 60 % of the window, not a literature value. */
    var DRIFT_MIN_COVERED = Math.ceil(WIN * 0.6);
    var winX = [],
      winY = [];
    for (var i = 0, wi = 0; i + WIN <= n; i += WIN, wi++) {
      var seg = rows.slice(i, i + WIN);
      /* ∅ this summed `r.spo2` over the whole window and divided by WIN, so every absent sample
         added a zero and pulled the window mean toward 0. A dropout then published a steep decline
         and the label read `Declining (hypovent)`. The mean now covers the MEASURED samples only,
         and a window under the coverage floor is ABSENT rather than low. `winX` carries the window
         ORDINAL, so a dropped window leaves a hole in the axis and the windows after it keep their
         position — a DELTA across a hole skips the pair, it does not close the gap. */
      var mw = _avgPresent(
        seg.map(function (r) {
          return r ? r.spo2 : null;
        })
      );
      if (mw && mw.n >= DRIFT_MIN_COVERED) {
        winX.push(wi);
        winY.push(mw.mean);
      }
    }
    if (winY.length < 3) return null;
    var lr = linReg(winX, winY);
    if (!lr) return null;
    var driftPerHr = +(lr.slope * (3600 / WIN)).toFixed(3);
    return {
      driftSlope: lr.slope,
      driftPerHr: driftPerHr,
      driftR2: lr.r2,
      driftWindows: winY.length,
      driftWindowsPossible: Math.floor(n / WIN),
      driftLabel: driftPerHr < -0.3 ? 'Declining (hypovent)' : driftPerHr > 0.3 ? 'Rising' : 'Stable'
    };
  }

  // ── B. ODI-2 ─────────────────────────────────────────────────────
  function computeODI2(rows) {
    var n = rows.length;
    if (n < 120) return null;
    var WIN = 300,
      count = 0;
    // O(n) sliding window: maintain running sum of spo2[max(0,i-WIN)..i-1]
    var winSum = 0,
      winLen = 0;
    /* §∅ — the crossing test below was repaired to read both samples, but the BASELINE it compares
       against still counted every hole as 0 % saturation: each absent second pulled the baseline
       down, fewer descents cleared `baseline - 2`, and `odi2Rate` came out understated — always in
       the reassuring direction. `rows` carries `spo2: null` wherever the device recorded nothing.
       The window now adds and subtracts the MEASURED members under the same test, so `winLen` is
       the measured count of the window and `winLen <= 0` refuses a window with nothing in it. */
    for (var i = 0; i < n; i++) {
      if (i > 0 && _has(rows[i - 1].spo2)) {
        winSum += rows[i - 1].spo2;
        winLen++;
      }
      if (i > WIN && _has(rows[i - WIN - 1].spo2)) {
        winSum -= rows[i - WIN - 1].spo2;
        winLen--;
      }
      if (winLen <= 0) continue;
      var baseline = winSum / winLen;
      /* 🔴 AN INDEX, SO THE FABRICATION IS PUBLISHED. `null <= baseline - 2` is true, so every hole
         that followed a present second counted as an ODI-2 event. Both samples must be read for a
         crossing into desaturation to have been observed. */
      if (_has(rows[i].spo2) && _has(rows[i - 1].spo2) && rows[i].spo2 <= baseline - 2 && rows[i - 1].spo2 > baseline - 2) count++;
    }
    var durationHr = _oxyLookedSec(rows).sec / 3600;
    return { odi2Count: count, odi2Rate: durationHr > 0 ? +(count / durationHr).toFixed(2) : null };
  }

  /* ── DXO-1 · THE SAME NIGHT UNDER THE OTHER COMMON ODI CRITERION (board #14007, plan #14017) ──────────
     The headline ODI-3/ODI-4 (`detectODI`) scores a dip against the trailing p90 CEILING of the last
     300 s and closes it on the level (`walkLevels`). That ceiling is deliberate (v22.36, DEX-EVENT-UNIFY): dense
     severe desaturations cannot drag it down. Much oximetry software scores a different criterion — the
     trailing MEAN of the last 120 s, frozen at onset, and a run that stays at or below `B − drop` for
     10 to 120 s. A mean sits below a p90 ceiling, so on a night whose SpO2 wanders by 3 % the two
     criteria part by a wide margin; a same-input diff against such a tool parted across the 5/h line.
     NEITHER IS WRONG, AND THE PRODUCT MUST NAME WHICH ONE IT PRINTS. This object is the mean-baseline
     index beside the headline, under its own name, so a reader holding a vendor report can set like
     beside like. It replaces nothing: the headline ODI, the AHI estimates and every satellite still
     read the ceiling events.
     §∅ — absent seconds never enter the baseline (measured members only, as `computeODI2`). A baseline
     window with no measured second is no baseline, so no event can open there. A run that reaches an
     absent second is a DISCONTINUITY: whether the dip continued is unknown, so the run is not counted
     and is published as `cutByGapN`. Under 60 measured seconds the rates refuse with a named reason. */
  var ODI_MB_WIN = 120, // trailing-mean window, s (1 Hz rows: one row is one second, as `detectODI`)
    ODI_MB_MIN = 10, // shortest kept run, s (last in-run second − first)
    ODI_MB_MAX = 120; // longest kept run, s
  function computeODIMeanBaseline(rows) {
    if (!Array.isArray(rows)) return null;
    var n = rows.length,
      spo2 = new Array(n),
      measured = 0;
    for (var k = 0; k < n; k++) {
      spo2[k] = rows[k] && _has(rows[k].spo2) ? rows[k].spo2 : null;
      if (spo2[k] != null) measured++;
    }
    var criterion = 'trailing mean of the measured SpO2 in the last ' + ODI_MB_WIN + ' s, frozen at onset; a run at or below baseline - drop lasting ' + ODI_MB_MIN + ' to ' + ODI_MB_MAX + ' s';
    var out = { criterion: criterion, measuredHours: +(measured / 3600).toFixed(2) };
    if (measured < 60) {
      out.odi3MeanBlCount = null;
      out.odi3MeanBl = null;
      out.odi4MeanBlCount = null;
      out.odi4MeanBl = null;
      out.reason = 'under-60-measured-seconds';
      return out;
    }
    // baseline[i] = mean of the MEASURED seconds in [i − WIN, i − 1]; null where that window holds none
    var bl = new Array(n),
      sum = 0,
      cnt = 0;
    for (var i = 0; i < n; i++) {
      if (i >= 1 && spo2[i - 1] != null) {
        sum += spo2[i - 1];
        cnt++;
      }
      if (i >= ODI_MB_WIN + 1 && spo2[i - ODI_MB_WIN - 1] != null) {
        sum -= spo2[i - ODI_MB_WIN - 1];
        cnt--;
      }
      bl[i] = cnt > 0 ? sum / cnt : null;
    }
    function walk(drop) {
      var count = 0,
        cutByGap = 0,
        overMax = 0,
        a = 0;
      while (a < n) {
        if (spo2[a] == null || bl[a] == null || spo2[a] > bl[a] - drop) {
          a++;
          continue;
        }
        var thr = bl[a] - drop, // frozen at onset: the baseline cannot chase the dip
          b = a,
          gap = false;
        while (b < n) {
          if (spo2[b] == null) {
            gap = true;
            break;
          }
          if (spo2[b] > thr) break;
          b++;
        }
        var dur = b - 1 - a;
        if (gap) cutByGap++;
        else if (dur > ODI_MB_MAX) overMax++;
        else if (dur >= ODI_MB_MIN) count++;
        a = b;
      }
      return { count: count, cutByGap: cutByGap, overMax: overMax };
    }
    var w3 = walk(3),
      w4 = walk(4),
      hrs = _oxyLookedSec(rows).sec / 3600;
    out.odi3MeanBlCount = w3.count;
    out.odi3MeanBl = +(w3.count / hrs).toFixed(1);
    out.odi4MeanBlCount = w4.count;
    out.odi4MeanBl = +(w4.count / hrs).toFixed(1);
    out.cutByGap3 = w3.cutByGap;
    out.cutByGap4 = w4.cutByGap;
    out.overMax3 = w3.overMax;
    out.overMax4 = w4.overMax;
    out.reason = null;
    return out;
  }

  // ── C. SpO2 Reactive Overshoot ────────────────────────────────────
  function computeSpO2Overshoot(rows, desat) {
    if (!desat || !desat.nadir || !desat.nadir.count || desat.nadir.count < 2) return null;
    var n = rows.length;
    var overshoots = [];
    var BW = 180; // baseline window: rows[max(0,i-BW)..i-1]
    var winSum = 0,
      winLen = 0; // O(n) running mean, replaces per-i slice+reduce
    /* §∅ — the same sum as `computeODI2`'s on a 180-second window: an absent second entered the
       baseline as 0 % and pushed it downward, so an overshoot was measured against a baseline
       nobody observed and the reactive-overshoot list ran over-populated. Measured members only;
       `winLen` is the measured count, and the existing `winLen < 30` floor now reads as the
       MEASURED support of the window. */
    for (var i = 0; i < n; i++) {
      if (i > 0 && _has(rows[i - 1].spo2)) {
        winSum += rows[i - 1].spo2;
        winLen++;
      }
      if (i > BW && _has(rows[i - 1 - BW].spo2)) {
        winSum -= rows[i - 1 - BW].spo2;
        winLen--;
      }
      if (i < 60 || i >= n - 120) continue;
      if (winLen < 30) continue;
      var local = winSum / winLen;
      var prev = rows[i - 1].spo2,
        curr = rows[i].spo2;
      /* §∅ — BOTH samples of the re-rise must have been measured. `null < local - 1` is TRUE, so an
         absent `prev` used to open a re-rise that nobody recorded a descent for, and the overshoot
         pushed below was then attributed to it. */
      if (!_has(prev) || !_has(curr)) continue;
      if (prev < local - 1 && curr >= local - 1) {
        /* §∅ — the post-window mean summed an absent second as 0 % too, so a hole in the recovery
           dragged `postMean` down and under-reported the very overshoot this function measures.
           Measured members only, and the existing support floor of 30 now counts MEASURED seconds:
           a recovery window nobody watched yields no overshoot rather than a small one. */
        var postSeg = [];
        for (var q = i + 60; q < Math.min(n, i + 120); q++) if (_has(rows[q].spo2)) postSeg.push(rows[q].spo2);
        if (postSeg.length < 30) continue;
        var postMean =
          postSeg.reduce(function (a, b) {
            return a + b;
          }, 0) / postSeg.length;
        var os = +(postMean - local).toFixed(2);
        if (os > 0) overshoots.push(os);
      }
    }
    if (!overshoots.length) return null;
    var mean = +(
      overshoots.reduce(function (a, b) {
        return a + b;
      }, 0) / overshoots.length
    ).toFixed(2);
    return { overshootMean: mean, overshootCount: overshoots.length, overshootLabel: mean > 1.5 ? 'Elevated (CS pattern)' : mean > 0.5 ? 'Mild' : 'Normal' };
  }

  /* ══ DEEP-AUDIT-FOLLOWUPS §C1 — the tail-slice family ═══════════════════════
     Four metrics reported on `rows.slice(-USE)`: the LAST 30–60 min of a 6–10 h night. §9 had already
     fixed the HEAD-slice twins; this family was left because it was "not proven to move a surfaced
     number". Measured across 76 real O2Ring nights by sliding the window end across each night, it
     moves a great deal — the published number is an artifact of where the recording stopped:

       metric          median swing    relative    nights whose published LABEL flips
       spo2Ac1              0.061          6 %              70 / 76
       hrLfHf              99            308 %              64 / 76
       respRateBpm         10.1 bpm       87 %              76 / 76   <- every night
       crossCorrLag       120 s          187 %              75 / 76

     Two different fixes, because these are two different kinds of quantity:

     - `spo2Ac1` is a GLOBAL statistic: lag-1 autocorrelation is defined over the whole series and
       costs O(n). It now uses the whole record. There is no window left to disclose.

     - The other three are LOCAL: an LF/HF ratio, a respiratory rate and a coupling lag are only
       meaningful where the signal is stationary, which a whole night is not (the Task-Force HRV
       convention is 5-min windows for exactly that reason). Computing them whole-record would trade
       an arbitrary window for a meaningless one. They are instead evaluated over CONSECUTIVE windows
       spanning the night and reduced by MEDIAN - the same robust-median shape PpgDex already uses for
       `sdnnRobust` and ECGDex for `window: 'epochMedian5min'`. The reported number now describes the
       night rather than its last half hour, and one disturbed window can no longer set it.

     All four DISCLOSE their basis in the export (`basis`, plus `windowsUsed` where a reduction
     happened) - the other half of what §C1 asked for: a consumer must be able to tell a whole-record
     number from a windowed one without reading the source. */
  var TAIL_WIN_SEC = 1800; // 30 min - the span each LOCAL metric is stationary over
  function _nightWindows(rows, winSec) {
    var out = [],
      n = rows.length;
    if (n < winSec) return out;
    // Consecutive, non-overlapping, anchored at the START so a short tail remnant is dropped rather
    // than evaluated on a partial window - a partial window is what made the old answer arbitrary.
    for (var i = 0; i + winSec <= n; i += winSec) out.push(rows.slice(i, i + winSec));
    return out;
  }
  function _medianOf(vals) {
    var v = vals
      .filter(function (x) {
        return x != null && isFinite(x);
      })
      .sort(function (a, b) {
        return a - b;
      });
    if (!v.length) return null;
    var h = v.length >> 1;
    return v.length % 2 ? v[h] : (v[h - 1] + v[h]) / 2;
  }

  // ── D. SpO2 Autocorrelation Lag-1 ────────────────────────────────
  function computeSpO2Autocorr(rows) {
    var n = rows.length;
    if (n < 300) return null;
    // §C1: whole record - ac1 is global and O(n); the 3600 cap bought nothing.
    /* §∅: `s` held the raw column, nulls included. `a + null` is `a`, so the mean summed absent
       seconds as nothing while still dividing by them, and `(null - m)` is `-m`, so each absence
       contributed a full squared deviation to both sums. A lag-1 autocorrelation also needs its two
       samples ADJACENT: a pair straddling an absent second is not a lag-1 pair, so the pair is
       dropped rather than closed over the gap. Probe: flat 98 for 300 s then absence read as
       oscillation. */
    var s = rows.map(function (r) {
      return r.spo2;
    });
    function _ok(v) {
      return v != null && isFinite(v);
    }
    var sum = 0,
      nMeasured = 0;
    for (var mi = 0; mi < n; mi++) {
      if (_ok(s[mi])) {
        sum += s[mi];
        nMeasured++;
      }
    }
    // §∅: re-floor on the MEASURED count, as computeSpO2Shape does.
    if (nMeasured < 300) return null;
    var m = sum / nMeasured;
    var num = 0,
      den = 0,
      pairs = 0;
    for (var i = 0; i < n - 1; i++) {
      if (!_ok(s[i]) || !_ok(s[i + 1])) continue;
      num += (s[i] - m) * (s[i + 1] - m);
      den += (s[i] - m) * (s[i] - m);
      pairs++;
    }
    if (den === 0 || pairs < 1) return null;
    var ac1 = +(num / den).toFixed(3);
    return {
      ac1: ac1,
      ac1Label: ac1 > 0.95 ? 'Sustained (hypoventilation)' : ac1 > 0.85 ? 'Persistent' : ac1 < 0.5 ? 'Oscillating (PB pattern)' : 'Transient',
      basis: 'wholeRecord', // §C1 disclosure
      // §∅: coverage beside the value — the correlation is over adjacent MEASURED pairs only
      nMeasured: nMeasured,
      nTotal: n,
      nPairs: pairs
    };
  }

  // ── E. HR Power Spectral Density (LF/HF) ─────────────────────────
  /* §C1: `_hrFreqBandsWindow` is the ORIGINAL kernel, unchanged, now scoped to one stationary window;
     `computeHRFreqBands` reduces it across the night by median. Keeping the kernel intact means the
     per-window physics is exactly what it always was — only the choice of which window to publish
     changed, which is the defect. */
  function computeHRFreqBands(rows) {
    var wins = _nightWindows(rows, TAIL_WIN_SEC);
    if (!wins.length) return _hrFreqBandsWindow(rows); // record shorter than one window: unchanged
    var per = /** @type {any[]} */ (
      wins
        .map(function (w) {
          return _hrFreqBandsWindow(w);
        })
        .filter(Boolean)
    );
    if (!per.length) return null;
    var lfhf = _medianOf(
      per.map(function (p) {
        return p.hrLfHf;
      })
    );
    /* Re-round every reduced value: a median of an EVEN count averages the two middles, so a median
       of 1-decimal powers can land on 0.15000000000000002 and ship that into the export. The per-
       window kernel's own precision is the contract; the reduction must not widen it. */
    var _r1 = function (v) {
      return v == null ? null : +v.toFixed(1);
    };
    /* ⚠️ THE COVERAGE MUST SURVIVE THE REDUCTION, or it is not disclosed where anyone reads it. The
       window returns hrBandsN/hrBandsTotal, but this aggregator medians the POWERS and builds its own
       object, so the counts were dropped for every record longer than one window — i.e. every real
       night. Summed across the windows the spectrum was actually taken over. */
    var _covN = per.reduce(function (a, q) {
      return a + (q && q.hrBandsN != null ? q.hrBandsN : 0);
    }, 0);
    var _covT = per.reduce(function (a, q) {
      return a + (q && q.hrBandsTotal != null ? q.hrBandsTotal : 0);
    }, 0);
    return {
      hrBandsN: _covN,
      hrBandsTotal: _covT,
      hrLfPow: _r1(
        _medianOf(
          per.map(function (p) {
            return p.hrLfPow;
          })
        )
      ),
      hrHfPow: _r1(
        _medianOf(
          per.map(function (p) {
            return p.hrHfPow;
          })
        )
      ),
      hrLfHf: lfhf == null ? null : +lfhf.toFixed(2),
      hrLfHfLabel: _lfhfLabel(lfhf),
      basis: 'medianOf' + TAIL_WIN_SEC / 60 + 'minWindows', // §C1 disclosure
      windowsUsed: per.length
    };
  }
  /* AN OUT-OF-RANGE RATIO IS NOT AN AUTONOMIC STATE (residue 2026-11-11). Both label sites read
     `lfhf > 4 ? 'SNS dominant'`, with no upper bound at all, so vigil's 2026-11-04 night published
     `SNS dominant` for a ratio of 57 derived from a 1 Hz pulse-rate series. No autonomic state puts
     57 times the power in LF: that ratio says the HF band collapsed, which is what a smoothed 1 Hz
     series does to 0.15-0.4 Hz content. Outside the stated window the label names the reason and
     makes no autonomic claim, while `hrLfHf` still publishes the ratio itself — the number is real,
     the verdict over it is not. The window is a pre-stated plausibility bound, not a literature
     value, and it never moves with the data it judges. */
  var LFHF_PLAUSIBLE_LO = 0.1;
  var LFHF_PLAUSIBLE_HI = 10;
  function _lfhfLabel(lfhf) {
    if (lfhf == null || !isFinite(lfhf)) return 'N/A';
    if (lfhf < LFHF_PLAUSIBLE_LO || lfhf > LFHF_PLAUSIBLE_HI) return 'Not resolvable — band ratio outside physiology at 1 Hz';
    return lfhf > 4 ? 'SNS dominant' : lfhf > 2 ? 'SNS-leaning' : 'Balanced';
  }
  /* §∅ · MEAN OVER THE MEASURED BEATS, AND AN ABSENT BEAT CONTRIBUTES NO DEVIATION.
     Shared by `_hrFreqBandsWindow` and `_respRateProxyWindow`, which carried this prologue
     BYTE-IDENTICALLY — the second site was found only because a unique-anchor assertion refused to
     patch an ambiguous match, and a one-site fix would have left its twin publishing the same
     fabrication.
     The defect: `reduce` added each null as 0 and divided by USE regardless, so one null in 1800
     pulled the mean 70.5 → 63.4; then `v - m` turned every null into a −m IMPULSE. HR dropouts
     arrive in BLOCKS, so both spectra were handed a train of impulses — the first reporting LF/HF
     power no heart produced, the second a RESPIRATION RATE read off the gap rather than off
     breathing (measured: 7.8 → 8.4 bpm, peak power 0 → 14.2, on a CONSTANT heart rate).
     Absent beats now sit at 0 AFTER detrending, which is where "no information" belongs in a
     mean-removed series: they add nothing to any bin. The power is biased DOWN in proportion to the
     gap rather than invented, and the measured count is returned so a caller can disclose it —
     reduced COVERAGE annotates (§∅ owner ruling 2026-09-17). No refusal threshold is invented here;
     the existing `n < 600` floor is the only one these functions were given.
     ⚠️ The strictly right treatment of a gapped series is Lomb-Scargle, which this suite already has
     (pulsedex-dsp.js, ECGDex, Integrator — not OxyDex). That is a METHOD change and an owner
     question, logged rather than taken. */
  function _detrendMeasured(hr) {
    var meas = hr.filter(function (v) {
      return v != null && isFinite(v);
    });
    if (!meas.length) return null;
    var m =
      meas.reduce(function (a, b) {
        return a + b;
      }, 0) / meas.length;
    return {
      series: hr.map(function (v) {
        return v == null || !isFinite(v) ? 0 : v - m;
      }),
      n: meas.length
    };
  }
  function _hrFreqBandsWindow(rows) {
    var n = rows.length;
    if (n < 600) return null;
    var USE = Math.min(n, 1800);
    var hr = rows.slice(-USE).map(function (r) {
      return r.hr;
    });
    var _dt = _detrendMeasured(hr);
    if (!_dt) return null;
    hr = _dt.series;
    function bandPow(lo, hi, nBins) {
      var power = 0;
      for (var b = 0; b < nBins; b++) {
        var f = lo + (b * (hi - lo)) / Math.max(1, nBins - 1);
        var re = 0,
          im = 0;
        for (var i = 0; i < USE; i++) {
          var ang = 2 * Math.PI * f * i;
          re += hr[i] * Math.cos(ang);
          im += hr[i] * Math.sin(ang);
        }
        power += (re * re + im * im) / USE;
      }
      return +(power / nBins).toFixed(1);
    }
    var lfPow = bandPow(0.04, 0.15, 5);
    var hfPow = bandPow(0.15, 0.4, 6);
    var lfhf = hfPow > 0 ? +(lfPow / hfPow).toFixed(2) : null;
    return { hrLfPow: lfPow, hrHfPow: hfPow, hrLfHf: lfhf, hrBandsN: _dt.n, hrBandsTotal: USE, hrLfHfLabel: _lfhfLabel(lfhf) };
  }

  // ── F. Respiratory Rate Proxy ─────────────────────────────────────
  /* §C1: original kernel scoped to one window (`_respRateProxyWindow`), reduced across the night by
     median. This was the worst of the four — 76 of 76 nights changed their published label depending
     on which half hour the recording happened to end in. */
  function computeRespRateProxy(rows) {
    var wins = _nightWindows(rows, TAIL_WIN_SEC);
    if (!wins.length) return _respRateProxyWindow(rows);
    var per = /** @type {any[]} */ (
      wins
        .map(function (w) {
          return _respRateProxyWindow(w);
        })
        .filter(Boolean)
    );
    if (!per.length) return null;
    var bpm = _medianOf(
      per.map(function (p) {
        return p.respRateBpm;
      })
    );
    if (bpm == null) return null;
    bpm = +bpm.toFixed(1);
    return {
      respRateBpm: bpm,
      rsaPeakFreq: +(bpm / 60).toFixed(4),
      rsaPeakPow: (function (v) {
        return v == null ? null : +v.toFixed(1); // see the re-round note in computeHRFreqBands
      })(
        _medianOf(
          per.map(function (p) {
            return p.rsaPeakPow;
          })
        )
      ),
      respRateLabel: bpm < 10 ? 'Slow (<10)' : bpm > 20 ? 'Fast (>20)' : 'Normal (10-20)',
      basis: 'medianOf' + TAIL_WIN_SEC / 60 + 'minWindows', // §C1 disclosure
      windowsUsed: per.length
    };
  }
  /* The published respiration rate: a null with its reason, never a number (see processNight).
     `respRateBpm` stays the key the render guard and every reader test, so an old reader still sees
     null. A fresh object per call, so no night can mutate another's. */
  function respRateRetracted() {
    return { respRateBpm: null, respRateLabel: null, reason: 'proxy-uninformative' };
  }

  function _respRateProxyWindow(rows) {
    var n = rows.length;
    if (n < 600) return null;
    var USE = Math.min(n, 1800);
    var hr = rows.slice(-USE).map(function (r) {
      return r.hr;
    });
    var _dt = _detrendMeasured(hr);
    if (!_dt) return null;
    hr = _dt.series;
    var bestPow = -1,
      bestFreq = 0.2;
    for (var k = 0; k < 20; k++) {
      var f = 0.13 + (k * (0.33 - 0.13)) / 19;
      var re = 0,
        im = 0;
      for (var i = 0; i < USE; i++) {
        var ang = 2 * Math.PI * f * i;
        re += hr[i] * Math.cos(ang);
        im += hr[i] * Math.sin(ang);
      }
      var p = (re * re + im * im) / USE;
      if (p > bestPow) {
        bestPow = p;
        bestFreq = f;
      }
    }
    var bpm = +(bestFreq * 60).toFixed(1);
    return {
      respRateBpm: bpm,
      rsaPeakFreq: isFinite(bestFreq) ? +bestFreq.toFixed(4) : 0,
      rsaPeakPow: +bestPow.toFixed(1),
      respRateLabel: bpm < 10 ? 'Slow (<10)' : bpm > 20 ? 'Fast (>20)' : 'Normal (10-20)'
    };
  }

  // ── G. HR Acceleration Asymmetry ─────────────────────────────────
  function computeHRAsymmetry(rows) {
    var n = rows.length;
    if (n < 120) return null;
    var ups = [],
      downs = [];
    for (var i = 1; i < n; i++) {
      // A hole makes a delta the size of the present sample and pushes it into `ups` or `downs`,
      // tilting the asymmetry by an amount that is pure coercion. Skip the pair.
      if (!_has(rows[i].hr) || !_has(rows[i - 1].hr)) continue;
      var d = rows[i].hr - rows[i - 1].hr;
      if (d > 0) ups.push(d);
      else if (d < 0) downs.push(-d);
    }
    if (!ups.length || !downs.length) return null;
    var meanUp =
      ups.reduce(function (a, b) {
        return a + b;
      }, 0) / ups.length;
    var meanDown =
      downs.reduce(function (a, b) {
        return a + b;
      }, 0) / downs.length;
    if (meanDown === 0) return null;
    var asym = +(meanUp / meanDown).toFixed(3);
    return {
      hrAccelAsym: asym,
      meanUpBpm: isFinite(meanUp) ? +meanUp.toFixed(2) : 0,
      meanDownBpm: isFinite(meanDown) ? +meanDown.toFixed(2) : 0,
      hrAsymLabel: asym > 1.15 ? 'Arousal-biased' : asym < 0.85 ? 'Vagally dominant' : 'Symmetric'
    };
  }

  // ── H. Nocturnal HR Quartile Trend ────────────────────────────────
  function computeHRQuartileTrend(rows) {
    var n = rows.length;
    if (n < 1200) return null;
    var q = Math.floor(n / 4);
    /* ∅ — the quartile mean is taken over the rows that CARRY a pulse, and the old `a + r.hr`
       divided a sum of the present values by the count of ALL rows, so every absence pulled the
       quarter towards zero. A quarter with no measured pulse has no mean, which refuses the whole
       trend: a flat arc of four zeros used to read "Flat" (residue
       2026-11-08-an-all-empty-hr-column-publishes-zeros-in-the-oxydex-hr-family). */
    var qCov = 0;
    var qs = [0, 1, 2, 3].map(function (i) {
      var seg = rows.slice(i * q, i === 3 ? n : (i + 1) * q);
      if (!seg.length) return null;
      var m = _avgPresent(
        seg.map(function (r) {
          return r.hr;
        })
      );
      if (!m) return null;
      qCov += m.n;
      return +m.mean.toFixed(1);
    });
    if (qs.indexOf(null) >= 0) return null;
    var q1hr = /** @type {number} */ (qs[0]);
    var q3hr = /** @type {number} */ (qs[2]);
    var arc = qs && qs.length >= 4 ? +(q3hr - q1hr).toFixed(1) : 0;
    return {
      hrQ1: qs && qs.length >= 4 ? qs[0] : null,
      hrQ2: qs && qs.length >= 4 ? qs[1] : null,
      hrQ3: qs && qs.length >= 4 ? qs[2] : null,
      hrQ4: qs && qs.length >= 4 ? qs[3] : null,
      hrArc: arc,
      remReemergence: /** @type {number} */ (qs[3]) > /** @type {number} */ (qs[2]) + 1,
      hrArcLabel: arc < -3 ? 'Good (declining arc)' : arc > 3 ? 'Rising (arousal)' : 'Flat',
      hrCoveredN: qCov,
      hrSpanN: n
    };
  }

  // ── I. SpO2-HR Cross-Correlation Peak Lag ────────────────────────
  /* §C1: original kernel scoped to one window, reduced across the night by median. The lag search
     spans 0-120 s, and the old tail slice swung across that entire range night to night — a reported
     "lag" that could be anything the search allows is not a measurement of coupling. */
  function computeSpO2HRLag(rows) {
    var wins = _nightWindows(rows, TAIL_WIN_SEC);
    if (!wins.length) return _spO2HRLagWindow(rows);
    var per = /** @type {any[]} */ (
      wins
        .map(function (w) {
          return _spO2HRLagWindow(w);
        })
        .filter(Boolean)
    );
    if (!per.length) return null;
    var lag = _medianOf(
      per.map(function (p) {
        return p.crossCorrLag;
      })
    );
    if (lag == null) return null;
    lag = Math.round(lag);
    return {
      crossCorrLag: lag,
      crossCorrPeak: (function (v) {
        return v == null ? null : +v.toFixed(3); // see the re-round note in computeHRFreqBands
      })(
        _medianOf(
          per.map(function (p) {
            return p.crossCorrPeak;
          })
        )
      ),
      crossCorrLabel: lag < 10 ? 'Near-zero lag (central pattern)' : lag < 30 ? 'Moderate lag' : 'Delayed lag',
      basis: 'medianOf' + TAIL_WIN_SEC / 60 + 'minWindows', // §C1 disclosure
      windowsUsed: per.length
    };
  }
  /* The overlap a lag needs before its correlation is reported: 60 s of rows where BOTH channels
     carry a value. Pre-stated here, never derived from the night it judges. */
  var LAG_MIN_PAIRS = 60;
  function _spO2HRLagWindow(rows) {
    var n = rows.length;
    if (n < 600) return null;
    var USE = Math.min(n, 1800);
    var seg = rows.slice(-USE);
    var spo2 = seg.map(function (r) {
      return r.spo2;
    });
    var hr = seg.map(function (r) {
      return r.hr;
    });
    /* ∅ — THE LAG BETWEEN TWO CHANNELS IS ONLY DEFINED WHERE BOTH OF THEM WERE MEASURED (residue
       2026-11-08-an-all-empty-hr-column-publishes-zeros-in-the-oxydex-hr-family). Each mean used to
       divide a sum of the present values by the FULL window length, and an absent member then
       entered the correlation as a large deviation from a mean it had also dragged down. A night
       with no pulse column gave `hr` all zeros, every `d2` zero, a correlation of 0 at every lag,
       and the winning lag was therefore lag 0 — published as "Near-zero lag (central pattern)".
       Both channels keep their POSITIONS, the means are taken over the present members, and a
       (spo2[i], hr[i+lag]) pair counts only when both members are present. */
    var pres2 = spo2.map(function (v) {
        return _has(v);
      }),
      presHr = hr.map(function (v) {
        return _has(v);
      });
    var ms2o = _avgPresent(spo2),
      mhro = _avgPresent(hr);
    if (!ms2o || !mhro) return null;
    var ms2 = ms2o.mean,
      mhr = mhro.mean;
    spo2 = spo2.map(function (v, i) {
      return pres2[i] ? v - ms2 : 0;
    });
    hr = hr.map(function (v, i) {
      return presHr[i] ? v - mhr : 0;
    });
    var bestLag = null,
      bestCor = -Infinity,
      bestPairs = 0;
    for (var lag = 0; lag <= 120; lag++) {
      var num = 0,
        d1 = 0,
        d2 = 0,
        pairs = 0;
      for (var i = 0; i < USE - lag; i++) {
        if (!pres2[i] || !presHr[i + lag]) continue;
        num += spo2[i] * hr[i + lag];
        d1 += spo2[i] * spo2[i];
        d2 += hr[i + lag] * hr[i + lag];
        pairs++;
      }
      // A correlation over less than a minute of overlap is not a measurement of coupling.
      if (pairs < LAG_MIN_PAIRS || !(d1 > 0) || !(d2 > 0)) continue;
      var cor = num / Math.sqrt(d1 * d2);
      if (cor > bestCor) {
        bestCor = cor;
        bestLag = lag;
        bestPairs = pairs;
      }
    }
    if (bestLag == null || !isFinite(bestCor)) return null;
    return {
      crossCorrLag: bestLag,
      crossCorrPeak: +bestCor.toFixed(3),
      crossCorrLabel: bestLag < 10 ? 'Near-zero lag (central pattern)' : bestLag < 30 ? 'Moderate lag' : 'Delayed lag',
      pairsN: bestPairs,
      spanN: USE
    };
  }

  // ── J. Spike Decay Time ───────────────────────────────────────────
  function computeSpikeDecay(rows, spikes) {
    if (!spikes || !spikes.length) return null;
    var decays = [];
    spikes.forEach(function (sp) {
      if (!sp || sp.baseline == null || sp.peak == null) return;
      /* §∅ A spike whose TIME was never measured is skipped, never searched around minute 0
         (residue 2026-11-26-oxydex-spike-time-absent-reads-as-midnight). The import adapter publishes
         `mfm` null for a spike whose stamp carries no HH:MM:SS, and `(sp.mfm || 0)` read that absence
         as midnight, which is in range. The +/- 300 s window then described an unrelated peak and no
         output said the time was absent. `oxydex-render.js` already refuses such a spike, and
         `spikeDecayCount` below reports the population that did contribute. */
      if (sp.mfm == null || !isFinite(sp.mfm)) return;
      var threshold = sp.baseline + 2;
      var peakIdx = -1;
      // Search near spike timestamp (±5 min) to avoid matching earlier spikes
      var startHr0 = rows.length > 0 ? rows[0].t.getUTCHours() * 60 + rows[0].t.getUTCMinutes() + rows[0].t.getUTCSeconds() / 60 : 0;
      var apxIdx = Math.round((sp.mfm - startHr0) * 60);
      var s0 = Math.max(0, apxIdx - 300),
        s1 = Math.min(rows.length, apxIdx + 300);
      for (var i = s0; i < s1; i++) {
        // `>=` under-counts rather than fabricating (a hole is never the peak), but it is guarded so the
        // safety is a decision rather than a coercion that happened to fall the right way.
        if (_has(rows[i].hr) && rows[i].hr >= sp.peak - 2 && rows[i].hr >= threshold) {
          peakIdx = i;
          break;
        }
      }
      if (peakIdx < 0) return;
      for (var j = peakIdx + 1; j < Math.min(rows.length, peakIdx + 300); j++) {
        /* §∅ N1-04 — `null <= threshold` IS TRUE (residue
           2026-11-15-oxydex-spikedecay-reads-a-hole-as-recovery). The first hole after a spike read
           as the recovery second, so the decay was measured to a second nobody recorded and a
           one-second "recovery" was labelled "Fast (<60s)". The walk must see a real sample — the
           same fix, for the same walk, that `computeSpikeUndershoot` below already carries. */
        if (_has(rows[j].hr) && rows[j].hr <= threshold) {
          decays.push(j - peakIdx);
          break;
        }
      }
    });
    if (!decays.length) return null;
    var mean = +(
      decays.reduce(function (a, b) {
        return a + b;
      }, 0) / decays.length
    ).toFixed(1);
    return { spikeDecayMeanS: mean, spikeDecayCount: decays.length, spikeDecayLabel: mean > 120 ? 'Prolonged (SNS load)' : mean > 60 ? 'Moderate' : 'Fast (<60s)' };
  }

  // ── K. Post-Spike HR Undershoot ───────────────────────────────────
  function computeSpikeUndershoot(rows, spikes) {
    if (!spikes || !spikes.length) return null;
    var undershoots = [];
    spikes.forEach(function (sp) {
      if (!sp || sp.baseline == null || sp.peak == null) return;
      /* §∅ Skip a spike with no time, for the reason `computeSpikeDecay` above states: `(sp.mfm || 0)`
         read an absent stamp as midnight and searched the wrong +/- 300 s window. */
      if (sp.mfm == null || !isFinite(sp.mfm)) return;
      var peakIdx = -1;
      // Search near spike timestamp to avoid matching wrong spike
      var startHr1 = rows.length > 0 ? rows[0].t.getUTCHours() * 60 + rows[0].t.getUTCMinutes() + rows[0].t.getUTCSeconds() / 60 : 0;
      var apxIdx1 = Math.round((sp.mfm - startHr1) * 60);
      var u0 = Math.max(0, apxIdx1 - 300),
        u1 = Math.min(rows.length, apxIdx1 + 300);
      for (var i = u0; i < u1; i++) {
        /* §∅ `null >= sp.peak - 2` is FALSE, so a hole under-counts here rather than fabricating —
           and the guard makes that a decision rather than a coercion that happened to fall the right
           way, which is what the same search in `computeSpikeDecay` above says of itself. */
        if (_has(rows[i].hr) && rows[i].hr >= sp.peak - 2) {
          peakIdx = i;
          break;
        }
      }
      if (peakIdx < 0) return;
      var recIdx = peakIdx;
      for (var j = peakIdx + 1; j < Math.min(rows.length, peakIdx + 200); j++) {
        /* 🔴 `null <= baseline + 1` IS TRUE, so the first hole after a spike read as the RECOVERY and
           the decay time was measured to a second nobody recorded. The walk must see a real sample. */
        if (_has(rows[j].hr) && rows[j].hr <= sp.baseline + 1) {
          recIdx = j;
          break;
        }
      }
      var postSeg = rows.slice(recIdx + 60, Math.min(rows.length, recIdx + 120));
      if (postSeg.length < 20) return;
      // ∅ — the same statement as the quartile trend: a present sum over the FULL segment length
      // reads an absent second as a pulse of zero and reports an undershoot nobody recorded.
      var postM = _avgPresent(
        postSeg.map(function (r) {
          return r.hr;
        })
      );
      if (!postM || postM.n < 20) return;
      var us = +(sp.baseline - postM.mean).toFixed(1);
      if (us > 0) undershoots.push(us);
    });
    if (!undershoots.length) return null;
    var mean = +(
      undershoots.reduce(function (a, b) {
        return a + b;
      }, 0) / undershoots.length
    ).toFixed(1);
    return { spikeUndershootMean: mean, spikeUndershootCount: undershoots.length, spikeUndershootLabel: mean > 4 ? 'Strong vagal rebound' : mean > 2 ? 'Moderate' : 'Weak (<2 bpm)' };
  }

  // ── L. Spike Rise Rate ────────────────────────────────────────────
  function computeSpikeRiseRate(spikes) {
    if (!spikes || !spikes.length) return null;
    var rates = [];
    spikes.forEach(function (sp) {
      if (!sp || sp.baseline == null || sp.peak == null || !sp.duration) return;
      var rise = sp.peak - sp.baseline;
      // sp.duration = seconds above 75 bpm threshold (sustain time, not rise time)
      // Use fixed 12s rise window (detectSpikes uses 12-sample window for peak detection)
      if (rise > 0) rates.push(+(rise / 12).toFixed(2)); // bpm/s over ~12s detection window
    });
    if (!rates.length) return null;
    var mean = +(
      rates.reduce(function (a, b) {
        return a + b;
      }, 0) / rates.length
    ).toFixed(2);
    return { spikeRiseRate: mean, spikeRiseLabel: mean > 5 ? 'Abrupt (>5 bpm/s)' : mean > 2 ? 'Moderate' : 'Gradual (<2 bpm/s)' };
  }

  // ── M. Data Gap Detection ─────────────────────────────────────────
  // A step longer than this is MISSING TIME, not a sample interval. The O2Ring samples at 1 Hz, so
  // two seconds is one skipped sample — loose enough that ordinary jitter never trips it. Named
  // because `computeDataGaps` (the QC lane) and `oxyCoverage` (the export block) must agree: a hole
  // one calls a gap and the other counts as recorded time is a contradiction the export would publish.
  var GAP_STEP_SEC = 2;
  /* OX-6 S2 — the plausible range of an SpO2 reading, named once for the CSV parser, for
     `processNight` and for `computeStats`. A pulse oximeter does not report SpO2 under 50 %. The
     pulse twin is `PULSE_PLAUSIBLE_MIN`/`PULSE_PLAUSIBLE_MAX` (OX-3), which `computeStats` reads too. */
  var OX_SPO2_MIN = 50,
    OX_SPO2_MAX = 100;
  function computeDataGaps(rows) {
    var n = rows.length;
    if (n < 2) return null;
    var gaps = [],
      maxGap = 0,
      last = null;
    /* A ROW WITH AN EMPTY READING IS NO RECORDED SECOND. The parser keeps such a row, so its stamps have
       no hole, and this count said "0 gaps, Clean" beside a coverage of 90 of 120 minutes. The step runs
       from one reading to the next one, with the limit of `oxyCoverage`. As there, a row with no `spo2`
       key makes no claim about the reading, and it counts as recorded. */
    for (var i = 0; i < n; i++) {
      if (Object.prototype.hasOwnProperty.call(rows[i], 'spo2') && !_has(rows[i].spo2)) continue;
      var dt = last != null && rows[i].t != null && rows[last].t != null ? (rows[i].t - rows[last].t) / 1000 : 0;
      last = i;
      if (dt > GAP_STEP_SEC) {
        gaps.push(dt);
        if (dt > maxGap) maxGap = dt;
      }
    }
    if (last === null) return null; // no reading at all: there is no step to measure, and "Clean" is not true
    var totalGap = gaps.reduce(function (a, b) {
      return a + b;
    }, 0);
    // DEEP-AUDIT-II §2.3 — gapPct is a fraction of TIME, so both sides must be seconds.
    // This divided gap SECONDS by a SAMPLE COUNT, which only looks right because the O2Ring
    // samples at exactly 1 Hz (n samples ≈ n seconds). At any other cadence the ratio is
    // scaled by fs, and because the denominator counted only RECORDED samples while the
    // numerator counted MISSING time, the result was biased high and unbounded above 100 %
    // (a true 25 % read 33.4 %). Denominator is now the wall-clock span the recording covers
    // — recorded time PLUS the gaps in it — so the value is a genuine percentage in [0,100].
    // It is rendered, via the generic auto-walk in oxydex-fusion.js.
    var _spanSec = rows[n - 1].t != null && rows[0].t != null ? (rows[n - 1].t - rows[0].t) / 1000 : 0;
    // ∅ ABSENCE-SURVEY 4fc9554e37da: with no wall-clock span the denominator is SYNTHESISED under an assumed
    // 1 Hz (the O2Ring's documented cadence). That is reduced coverage, so it is annotated, not refused —
    // `gapSpanSource` names it. Added only on the fallback, so a stamped night's output is byte-identical.
    var _assumed = !(_spanSec > 0);
    if (_assumed) _spanSec = n + totalGap;
    var _out = {
      gapCount: gaps.length,
      maxGapSec: +maxGap.toFixed(0),
      gapPct: +Math.min(100, (totalGap / _spanSec) * 100).toFixed(1),
      gapLabel: maxGap > 120 ? 'Significant gap (>2min)' : maxGap > 10 ? 'Minor gaps' : 'Clean'
    };
    if (_assumed) _out.gapSpanSource = 'assumed-1Hz';
    return _out;
  }

  /* recording.coverage for an oximetry night — INTEGRATOR-GAP-AWARE-OVERLAP part 2.
     `computeDataGaps` has always FOUND these holes; it reported them as a QC percentage and threw the
     positions away. The Integrator needs the positions: `durationMin` is the envelope, and dividing a
     confirmed apnea count by an envelope that contains an hour of missing oximetry overstates the
     denominator and understates the index. Same rows, same threshold, one extra product.

     Null when the night is contiguous — the common case, and the one that keeps every clean export
     byte-identical. */
  /* Relabels a coverage block whose holes came from a CLOCK STEP rather than from a dropout. Returns
     the same object shape (additively relabelled) so every consumer keeps working, and returns the
     input untouched when there is nothing to relabel. */
  function _oxyLabelCoverage(cov, stats) {
    if (!cov || !stats || stats.clockNonMonotonic !== true) return cov;
    cov.kind = 'discontinuous';
    return cov;
  }

  function oxyCoverage(rows, t0Ms) {
    if (!rows || rows.length < 2) return null;
    var segs = [],
      segStart = null,
      prev = null;
    /* 🔴 AN ABSENT READING BREAKS A SEGMENT, exactly as a missing row's time hole used to. This loop
       segmented on TIME only, which worked because parseCSV DELETED absent rows: a finger-off hole
       arrived as a gap between stamps. Since those rows are carried (2026-10-11, §∅) the timeline is
       contiguous, one segment is found, and `segs.length < 2` returned null — so the fix that made
       absence visible in the parser would have made it INVISIBLE here, silently removing the
       `recording.coverage` declaration the Integrator's apnea denominator rests on.
       Breaking on the reading is also the more honest measure: coverage now describes seconds that
       carry a VALUE, not rows that exist. Verified on the committed gappy twin — 2 segments, ~5398 s
       recorded inside a ~7199 s envelope, which is what §2.2 already asserted. */
    for (var i = 0; i < rows.length; i++) {
      var t = rows[i] && rows[i].t;
      if (t == null || !isFinite(t)) continue;
      /* Clock Contract §1 — a segment edge is floating ms, a NUMBER. `row.t` is the compat Date, and a
         Date edge serialised as a "…Z" ISO string that the Integrator's `isFinite(startMs)` dropped. */
      t = +t;
      /* ⚠️ AN ABSENT READING IS NOT A MISSING KEY, and the difference is a published contract. This
         function is called with bare stamp rows (`{ t }`) as well as with real recording rows, and
         treating a missing `spo2` property as an absence made EVERY such row break a segment — the
         40-minute/20-minute-hole unit test went from 2 segments to null. So the break fires only when
         the row CARRIES an spo2 that is not a number: an explicit `null` from a `'- -'` cell is an
         absence, while no property at all is a caller that is not declaring SpO₂ coverage. */
      var _hasSpo2 = Object.prototype.hasOwnProperty.call(rows[i], 'spo2');
      var _sv = rows[i].spo2;
      if (_hasSpo2 && (_sv == null || !isFinite(_sv))) {
        if (segStart !== null && prev !== null) {
          segs.push([segStart, prev]);
          segStart = null;
          prev = null;
        }
        continue;
      }
      if (segStart === null) segStart = t;
      else if ((t - prev) / 1000 > GAP_STEP_SEC) {
        segs.push([segStart, prev]);
        segStart = t;
      }
      prev = t;
    }
    if (segStart !== null && prev !== null) segs.push([segStart, prev]);
    if (segs.length < 2) return null; // contiguous ⇒ no claim to make (DexExport contract)
    // t0Ms is the night's anchor; the rows already carry absolute floating ms, so it is only a guard
    // against a stampless night reaching us — one that cannot be placed on a clock cannot declare
    // coverage on one either.
    if (t0Ms == null || !isFinite(t0Ms)) return null;
    return typeof DexExport !== 'undefined' && DexExport && DexExport.coverageFromSegments ? DexExport.coverageFromSegments(segs, { source: 'sensor-dropout' }) : null;
  }

  // ── N. HR Flatline Runs ───────────────────────────────────────────
  /* L2 — the LENGTH of a run is the sign of a frozen channel, not the number of runs. A usual night holds
     10 to 23 runs of 30 to 60 s and read "firmware artifact", while one hour of frozen pulse adds one run.
     Five minutes is five times the usual longest run. The cut is this suite's own. */
  var FLATLINE_LONG_SEC = 300;
  function computeHRFlatlines(rows) {
    var n = rows.length;
    if (n < 60) return null;
    /* §∅: the run test was `rows[i].hr === rows[i - 1].hr`, and `null === null` is TRUE, so a
       channel that never reported read as one long flatline. Probe: 70 all-null HR rows returned
       flatlineCount 1, maxFlatlineSec 70 and the label "Occasional" — a firmware-artifact verdict
       over a channel with no firmware output at all. An absent sample equals nothing; it ENDS the
       run, because the two measured samples around it are not adjacent in the signal. */
    var flatCount = 0,
      maxFlat = 0,
      run = 0,
      nMeasured = 0,
      prev = null;
    function _closeRun() {
      if (run >= 30) {
        flatCount++;
        if (run > maxFlat) maxFlat = run;
      }
      run = 0;
    }
    for (var i = 0; i < n; i++) {
      var hv = rows[i].hr;
      if (hv == null || !isFinite(hv)) {
        _closeRun();
        prev = null;
        continue;
      }
      nMeasured++;
      if (prev != null && hv === prev) run++;
      else {
        _closeRun();
        run = 1;
      }
      prev = hv;
    }
    _closeRun();
    // §∅: re-floor on the MEASURED count, as computeSpO2Shape does — 60 absent rows are not a record.
    if (nMeasured < 60) return null;
    return {
      flatlineCount: flatCount,
      maxFlatlineSec: maxFlat,
      flatlineLabel: maxFlat >= FLATLINE_LONG_SEC ? 'Long (possible firmware artifact)' : flatCount > 0 ? 'Occasional' : 'None',
      // §∅: coverage beside the value — the runs are over measured seconds only
      nMeasured: nMeasured,
      nTotal: n
    };
  }

  // ── O. SpO2 Ceiling Artifact ──────────────────────────────────────
  /* L1 — the same fault: four runs of 5 s read as a sensor lift, and one run of 5,340 s read "Occasional".
     The label reads the longest run and the share of the record. The two cuts are this suite's own. */
  var CEILING_LONG_SEC = 600;
  var CEILING_HIGH_PCT = 10;
  function computeSpO2Ceiling(rows) {
    var n = rows.length;
    if (n < 60) return null;
    var ceilingRuns = 0,
      maxCeil = 0,
      totalCeilSec = 0,
      run = 0;
    for (var i = 0; i < n; i++) {
      /* A ceiling RUN. `null >= 99` is false, so a hole already broke it — by coercion, not by
         intent. Stated explicitly: a second that was not read is not a second at the ceiling. */
      if (_has(rows[i].spo2) && rows[i].spo2 >= 99) {
        run++;
      } else {
        if (run >= 5) {
          ceilingRuns++;
          if (run > maxCeil) maxCeil = run;
          totalCeilSec += run;
        }
        run = 0;
      }
    }
    if (run >= 5) {
      ceilingRuns++;
      if (run > maxCeil) maxCeil = run;
      totalCeilSec += run;
    }
    // ceilingPct derived from runs only (not scattered samples) so pct and label agree
    return {
      ceilingRuns: ceilingRuns,
      maxCeilingSec: maxCeil,
      ceilingPct: +((totalCeilSec / n) * 100).toFixed(1),
      ceilingLabel: maxCeil >= CEILING_LONG_SEC || (totalCeilSec / n) * 100 >= CEILING_HIGH_PCT ? 'Sensor lift possible' : ceilingRuns > 0 ? 'Occasional' : 'None'
    };
  }

  // ═══════════════════════════════════════════════════════════════════
  // v20.7: 18 NEW METRICS — all derivable from SpO2 / HR / Motion 1Hz
  // ═══════════════════════════════════════════════════════════════════

  // ── 1. ODRI: Oxygen Desaturation Regularity Index ────────────────
  // ODI3/ODI1 — ratio → 1.0 = nearly all dips ≥3% = CS/PB signature
  function computeODRI(odi1, odi3) {
    if (!odi1 || !odi3) return null;
    /* §∅ `|| 0` READ A REFUSED INDEX AS A RATE OF ZERO. `detectODI` now returns null members when
       the night measured under a minute of SpO2, and this `|| 0` turned the ODI-3 refusal into
       `odri = 0`, labelled "Low (mixed/OA)" — a stated finding over two indices that do not exist.
       A ratio needs both its terms measured. */
    var r1 = odi1.rate != null ? odi1.rate : odi1.odi1Rate;
    var r3 = odi3.rate != null ? odi3.rate : odi3.odi3Rate;
    if (!_has(r1) || !_has(r3)) return null;
    if (r1 === 0) return null;
    var odri = +(r3 / r1).toFixed(3);
    return { odri: odri, odriLabel: odri > 0.85 ? 'High (CS/PB pattern)' : odri > 0.6 ? 'Moderate' : 'Low (mixed/OA)' };
  }

  // ── 2. SpO2 Percentile Distribution (p5,p10,p25,p75) ────────────
  function computeSpO2Percentiles(rows) {
    var n = rows.length;
    if (n < 60) return null;
    /* §∅ N1-02 — A SORT DOES NOT SKIP WHAT IT CANNOT COMPARE (residue
       2026-11-15-oxydex-spo2-percentiles-sort-nulls-as-zero). `a - b` coerces `null` to 0, so every
       absent second sorted BELOW every measured one: p5 and p10 came back at a saturation of 0, and
       `spo2IQR` was then taken between two ranks the night never measured. The distribution is over
       the samples that EXIST, which is the convention `computeSpO2Shape` states for this same column
       two functions below, down to its 60-sample floor. A fully measured night is unchanged, because
       the measured count then equals the row count and every rank is the rank it was. */
    var _meas = [];
    for (var _pi = 0; _pi < n; _pi++) if (_has(rows[_pi].spo2)) _meas.push(rows[_pi].spo2);
    var _m = _meas.length;
    if (_m < 60) return null;
    var sorted = _meas.sort(function (a, b) {
      return a - b;
    });
    function pct(p) {
      return sorted[Math.floor((p / 100) * (_m - 1))];
    }
    return { spo2P5: pct(5), spo2P10: pct(10), spo2P25: pct(25), spo2P75: pct(75), spo2P90: pct(90), spo2IQR: pct(75) - pct(25) };
  }
  /* §∅ MET-6 — the named reason beside a null `spo2Pct`. computeSpO2Percentiles answers a bare null
     (its callers and tests read that shape), so the night carries the cause in a field of its own:
     `record-too-short` under 60 rows, `too-few-measured-samples` under 60 measured saturations.
     A measured distribution answers null here. */
  function spo2PercentilesReason(rows) {
    var n = rows ? rows.length : 0;
    if (n < 60) return 'record-too-short';
    var m = 0;
    for (var i = 0; i < n; i++) if (_has(rows[i].spo2)) m++;
    return m < 60 ? 'too-few-measured-samples' : null;
  }

  // ── 3. SpO2 Histogram Kurtosis & Skewness ─────────────────────────
  function computeSpO2Shape(rows) {
    var n = rows.length;
    if (n < 60) return null;
    // §∅: every moment here is a sum, and `a + null` is a — so an absent second
    // enters the distribution as 0 % saturation and drags the mean, the SD, the
    // skew and the kurtosis with it. Ten absent seconds in a clean night moved
    // the kurtosis from 6.6 to 1655 and flipped the label to "Leptokurtic".
    var s = [];
    for (var si = 0; si < n; si++) {
      var sv = rows[si].spo2;
      if (sv != null && isFinite(sv)) s.push(sv);
    }
    var m = s.length;
    if (m < 60) return null;
    var mean =
      s.reduce(function (a, b) {
        return a + b;
      }, 0) / m;
    var m2 = 0,
      m3 = 0,
      m4 = 0;
    for (var i = 0; i < m; i++) {
      var d = s[i] - mean;
      m2 += d * d;
      m3 += d * d * d;
      m4 += d * d * d * d;
    }
    m2 /= m;
    m3 /= m;
    m4 /= m;
    var sd = Math.sqrt(m2);
    if (sd === 0) return null;
    var skew = +(m3 / (sd * sd * sd)).toFixed(3);
    var kurt = +(m4 / (m2 * m2)).toFixed(3); // excess kurtosis = kurt - 3
    var excessKurt = +(kurt - 3).toFixed(3);
    return {
      // §∅: an unmeasurable mean is null, never a 0 % saturation
      spo2Mean: isFinite(mean) ? +mean.toFixed(2) : null,
      spo2SD: isFinite(sd) ? +sd.toFixed(2) : null,
      spo2Skew: skew,
      spo2Kurt: kurt,
      spo2ExcessKurt: excessKurt,
      spo2SkewLabel: skew < -0.5 ? 'Left-skewed (hypox burden)' : skew > 0.5 ? 'Right-skewed' : 'Near-symmetric',
      spo2KurtLabel: excessKurt > 2 ? 'Leptokurtic (heavy tails/events)' : excessKurt < 0 ? 'Platykurtic' : 'Normal-ish',
      // §∅: coverage beside the value — the shape is over measured seconds only
      nMeasured: m,
      nTotal: n
    };
  }

  // ── 4. HR Coefficient of Variation ────────────────────────────────
  function computeHRCV(rows) {
    var n = rows.length;
    if (n < 60) return null;
    // §∅: `a + null` is a, so an absent second reads as 0 bpm — it lowers the mean
    // and inflates the SD, and the coefficient of variation is their ratio, so a
    // dropout alone can carry the night from "Low" to "High variability".
    var hr = [];
    for (var hi = 0; hi < n; hi++) {
      var hv = rows[hi].hr;
      if (hv != null && isFinite(hv)) hr.push(hv);
    }
    var m = hr.length;
    if (m < 60) return null;
    var mean =
      hr.reduce(function (a, b) {
        return a + b;
      }, 0) / m;
    if (!mean || mean <= 0) return null;
    var sd = Math.sqrt(
      hr.reduce(function (a, b) {
        return a + (b - mean) * (b - mean);
      }, 0) / m
    );
    // §∅: an unmeasurable ratio is null, never a 0 % coefficient
    var cv = isFinite(sd / mean) ? +((sd / mean) * 100).toFixed(2) : null;
    if (cv === null) return null;
    return {
      hrCV: cv,
      hrCVmean: +mean.toFixed(1),
      hrCVsd: +sd.toFixed(2),
      hrCVlabel: cv > 12 ? 'High variability' : cv > 6 ? 'Moderate' : 'Low (<6%)',
      // §∅: coverage beside the value — the CV is over measured seconds only
      nMeasured: m,
      nTotal: n
    };
  }

  // ── 5. Hypoxic Dose + Desaturation AUC ────────────────────────────
  // HD = Σ(94-SpO2) per second below 94%   [Lévy 2022]
  // AUC = Σ(baseline-SpO2) per second during each event
  function computeHypoxicDose(rows) {
    var n = rows.length;
    if (n < 60) return null;
    var WIN = 300;
    var hd94 = 0,
      hd90 = 0,
      hd88 = 0,
      auc = 0,
      nMeasured = 0;
    // O(n) sliding window for AUC baseline (rows[max(0,i-WIN)..i-1])
    var winSum = 0,
      winLen = 0;
    for (var i = 0; i < n; i++) {
      if (i > 0) {
        // §∅: absences stay out of the baseline window (null is not 0)
        var prev = rows[i - 1].spo2;
        if (prev != null) {
          winSum += prev;
          winLen++;
        }
      }
      if (i > WIN) {
        var old = rows[i - WIN - 1].spo2;
        if (old != null) {
          winSum -= old;
          winLen--;
        }
      }
      var v = rows[i].spo2;
      // §∅: an absent second contributes nothing — `94 - null` is 94, the maximum,
      // so without this a dropout fabricates the worst possible dose.
      if (v == null) continue;
      nMeasured++;
      if (v < 94) hd94 += 94 - v;
      if (v < 90) hd90 += 90 - v;
      if (v < 88) hd88 += 88 - v;
      if (winLen > 0) {
        var base = winSum / winLen;
        if (v < base - 1) auc += base - v;
      }
    }
    /* ∅ no measured SpO2 second ⇒ no dose and no rate: the rate fell back to 0 and read
       'Low (<60/hr)', which computeKarvonenZones scored as a measured load. Refuse like the n < 60 arm. */
    if (nMeasured === 0) return null;
    var durationHr = nMeasured / 3600;
    return {
      hd94: +hd94.toFixed(0),
      hd90: +hd90.toFixed(0),
      hd88: +hd88.toFixed(0),
      hd94PerHr: durationHr > 0 ? +(hd94 / durationHr).toFixed(1) : 0,
      desatAUC: +auc.toFixed(0),
      hd94Label: (durationHr > 0 ? hd94 / durationHr : 0) > 200 ? 'High (>200/hr)' : (durationHr > 0 ? hd94 / durationHr : 0) > 60 ? 'Moderate' : 'Low (<60/hr)',
      // §∅: coverage beside the value — the dose is over measured seconds only
      nMeasured: nMeasured,
      nTotal: n
    };
  }

  // ── 6. T88 / T85 ──────────────────────────────────────────────────
  function computeT88T85(rows) {
    var n = rows.length;
    if (n < 60) return null;
    // §∅: count measured seconds below threshold only — `null < 88` is TRUE,
    // so without the null guard a dropout reads as time in severe hypoxemia.
    var measured = rows.filter(function (r) {
      return r.spo2 != null;
    });
    var m = measured.length;
    var t88 = measured.filter(function (r) {
      return r.spo2 < 88;
    }).length;
    var t85 = measured.filter(function (r) {
      return r.spo2 < 85;
    }).length;
    var _durationHr = m / 3600;
    return {
      /* ∅ MSX-25 (Shrike 2486 A3) — the seconds and minutes follow the same rule as the share below. */
      t88Sec: m === 0 ? null : t88,
      t88Min: m === 0 ? null : +(t88 / 60).toFixed(1),
      /* API sweep F007 — a share over no measured second is absent, not 0 % and not 'None'. */
      t88Pct: m > 0 ? +((t88 / m) * 100).toFixed(2) : null,
      t85Sec: m === 0 ? null : t85,
      t85Min: m === 0 ? null : +(t85 / 60).toFixed(1),
      t85Pct: m > 0 ? +((t85 / m) * 100).toFixed(2) : null,
      t88Label: m === 0 ? null : (t88 / m) * 100 > 1 ? 'Severe hypoxemia (>1%)' : (t88 / m) * 100 > 0 ? 'Present' : 'None',
      ...(m === 0 ? { t88Reason: 'no measured SpO2 second' } : {}),
      // §∅: coverage beside the value
      nMeasured: m,
      nTotal: n
    };
  }

  // ── 7. Longest Continuous Still Period (LCSP) ─────────────────────
  function computeLCSP(rows) {
    var n = rows.length;
    if (n < 60) return null;
    // ∅ the period is a run of rows READ as still (`motion === 0`); with no motion read on any row there is no run to
    // measure, and a 0-minute "Severely fragmented" period would describe a channel that was never there
    var anyMotion = false;
    for (var m = 0; m < n && !anyMotion; m++) anyMotion = rows[m].motion != null && isFinite(rows[m].motion);
    if (!anyMotion) return null;
    var maxRun = 0,
      run = 0,
      startMax = 0,
      startCur = 0;
    var cadence = _hrCadenceMs(rows);
    for (var i = 0; i < n; i++) {
      // Rows missing from the file end a run: nobody saw the person still across the hole.
      if (run > 0 && cadence != null && _rowTMs(rows[i]) - _rowTMs(rows[i - 1]) > _HR_PAIR_CAP_MULT * cadence) run = 0;
      if (rows[i].motion === 0) {
        if (run === 0) startCur = i;
        run++;
        if (run > maxRun) {
          maxRun = run;
          startMax = startCur;
        }
      } else {
        run = 0;
      }
    }
    var lcspMin = +(maxRun / 60).toFixed(1);
    var lcspStartMin = +(startMax / 60).toFixed(0);
    return {
      lcspSec: maxRun,
      lcspMin: lcspMin,
      lcspStartMin: lcspStartMin
      /* The verdict label lcspLabel left on 2026-12-25 (#25275 §1): no source gives its 20/45/90-minute
         bands. Its reason field lcspLabelReason and the record length lcspRecordMin left with it. */
    };
  }

  // ── 8. Poincaré SD1 / SD2 ─────────────────────────────────────────
  // SD1=short-term (parasympathetic), SD2=long-term (sympathetic)
  function computePoincareSD(rows) {
    var n = rows.length;
    if (n < 120) return null;
    // §∅: the motion filter already made this array non-contiguous, so dropping the
    // absent beats changes nothing about contiguity — it only stops `a + null` and
    // `hr[i + 1] - null` from reading an unmeasured second as 0 bpm, which lands in
    // SD2 as a ~60 bpm excursion and in SD1 as a step of the same size.
    var hr = rows
      .filter(function (r) {
        return r.motion === 0 && r.hr != null && isFinite(r.hr);
      })
      .map(function (r) {
        return r.hr;
      });
    var m = hr.length;
    if (m < 60) return null;
    // SD1 = sqrt(0.5 * RMSSD²), SD2 = sqrt(2*SDNN² - 0.5*RMSSD²)  [standard Poincaré formulas]
    var hMean =
      hr.reduce(function (a, b) {
        return a + b;
      }, 0) / m;
    var hVar =
      hr.reduce(function (a, b) {
        return a + (b - hMean) * (b - hMean);
      }, 0) / m;
    // SD1 = sqrt(0.5 * RMSSD²), SD2 = sqrt(2*SDNN² - 0.5*RMSSD²)
    var rmssd2 =
      hr.slice(0, m - 1).reduce(function (a, v, i) {
        return a + (hr[i + 1] - v) * (hr[i + 1] - v);
      }, 0) /
      (m - 1);
    var sdnn2 = hVar;
    var sd1 = +Math.sqrt(0.5 * rmssd2).toFixed(2);
    var sd2 = +Math.sqrt(Math.max(0, 2 * sdnn2 - 0.5 * rmssd2)).toFixed(2);
    var ratio = sd2 > 0 ? +(sd1 / sd2).toFixed(3) : null;
    return {
      sd1: sd1,
      sd2: sd2,
      sd1sd2Ratio: ratio,
      // 1Hz proxy thresholds in bpm (not ms); sd1≈RMSSD/√2 ≈ 0.3-0.6 bpm typical
      sd1Label: sd1 < 0.4 ? 'Low (1Hz proxy)' : sd1 > 1.0 ? 'High (1Hz proxy)' : 'Normal (1Hz proxy)',
      sd2Label: sd2 < 2 ? 'Low sympathetic modulation (1Hz proxy)' : 'Normal (1Hz proxy)',
      // §∅: coverage beside the value — the pair is over measured still seconds only
      nMeasured: m,
      nTotal: n
    };
  }

  // ── 9. SpO2 → HR Response Efficiency ─────────────────────────────
  // Per desat event: HR rise / SpO2 drop magnitude. Low = blunted arousal
  function computeO2HREfficiency(rows, desat) {
    if (!desat || !desat.events || !desat.events.length) return null;
    var ratios = [];
    desat.events.forEach(function (ev) {
      if (!ev || ev.depth == null || ev.depth <= 0) return;
      // Find HR change in 30s after nadir index
      var nadirIdx = ev.nadirIdx != null ? ev.nadirIdx : -1;
      if (nadirIdx < 0 || nadirIdx >= rows.length) return;
      /* §∅ N1-11 — AN ABSENT PRE-WINDOW INFLATED THE RATIO SEVENFOLD (residue
         2026-11-15-oxydex-o2hr-efficiency-null-prewindow-inflates, measured 14 against 2). Both
         windows summed `rows[j].hr` over the window LENGTH, so each absent second entered as a pulse
         of 0 bpm: a hole before the nadir pulled `preHR` toward zero, `hrRise = postHR - preHR` grew
         by most of a heart rate, and the event published an arousal response it never had. The
         single-sample fallback carried the same defect in its sharpest form, reading one possibly
         absent second as the whole pre-event pulse. Both means are over the present samples through
         the house helper, and an event whose window lacks the support is DROPPED rather than scored —
         the treatment `computeSpikeUndershoot` gives the same shape of mean, at the same share of the
         window (`postM.n < 20` of 60 samples, a third): 4 of these 10 and 10 of these 30.
         `o2hrEffN` already reports how many events were scored, so the drop has a population. */
      var preStart = Math.max(0, nadirIdx - 10);
      var _preM = _avgPresent(
        rows.slice(preStart, nadirIdx).map(function (r) {
          return r.hr;
        })
      );
      if (!_preM || _preM.n < 4) return;
      var preHR = _preM.mean;
      // postHR: mean 5-35s after nadir (skip nadir itself to avoid including trough)
      var postEnd = Math.min(rows.length, nadirIdx + 35);
      var _postM = _avgPresent(
        rows.slice(Math.min(rows.length - 1, nadirIdx + 5), postEnd).map(function (r) {
          return r.hr;
        })
      );
      if (!_postM || _postM.n < 10) return;
      var postHR = _postM.mean;
      var hrRise = Math.max(0, postHR - preHR);
      var ratio = +(hrRise / ev.depth).toFixed(2);
      ratios.push(ratio);
    });
    if (!ratios.length) return null;
    var mean = +(
      ratios.reduce(function (a, b) {
        return a + b;
      }, 0) / ratios.length
    ).toFixed(2);
    var min_ = +Math.min.apply(null, ratios).toFixed(2);
    var max_ = +Math.max.apply(null, ratios).toFixed(2);
    return {
      o2hrEff: mean,
      o2hrEffMin: min_,
      o2hrEffMax: max_,
      o2hrEffN: ratios.length,
      o2hrEffLabel: _shapeLabel(ratios.length, mean < 0.3 ? 'Blunted arousal response' : mean < 0.8 ? 'Moderate' : 'Robust response')
    };
  }

  // ── 10. Conditional SpO2 Mean (motion vs no-motion) ──────────────
  function computeConditionalSpO2(rows) {
    var n = rows.length;
    if (n < 60) return null;
    var still = rows.filter(function (r) {
      return r.motion === 0;
    });
    var moving = rows.filter(function (r) {
      return r.motion > 0;
    });
    if (!still.length) return null;
    // §∅: the two filters read the MOTION channel, and the sums then read SpO2 — a
    // second that was still but unmeasured entered its mean as 0 %. Absence is not
    // distributed evenly between rest and movement, so the DELTA moved too, and the
    // delta is what the label calls an apnea pattern.
    function _measured(src_) {
      var out = [];
      for (var i = 0; i < src_.length; i++) {
        var v = src_[i].spo2;
        if (v != null && isFinite(v)) out.push(v);
      }
      return out;
    }
    var stillV = _measured(still);
    var movingV = _measured(moving);
    if (!stillV.length) return null;
    var meanStill = +(
      stillV.reduce(function (a, v) {
        return a + v;
      }, 0) / stillV.length
    ).toFixed(2);
    var meanMoving = movingV.length
      ? +(
          movingV.reduce(function (a, v) {
            return a + v;
          }, 0) / movingV.length
        ).toFixed(2)
      : null;
    var delta = meanMoving !== null ? +(meanStill - meanMoving).toFixed(2) : null;
    return {
      spo2StillMean: meanStill,
      spo2MovingMean: meanMoving,
      spo2MotionDelta: delta,
      // stillPct reads the motion channel, so its denominator stays the whole recording
      stillPct: +((still.length / n) * 100).toFixed(1),
      // §∅: coverage beside each mean — how many of those seconds carried a reading
      nStillMeasured: stillV.length,
      nStillTotal: still.length,
      nMovingMeasured: movingV.length,
      nMovingTotal: moving.length,
      // delta = stillMean - movingMean: positive → rest has higher SpO2 → motion creates artifact
      motionArtifactLabel:
        delta !== null && delta > 1 ? 'Motion artifact likely (SpO2 lower during movement)' : delta !== null && delta < -1 ? 'True apnea pattern (SpO2 worse at rest)' : 'No significant difference'
    };
  }

  // ── 11. SpO2 Nadir Trend Across Night ────────────────────────────
  // Linear regression of sequential event nadir SpO2 values
  /* The two floors a nadir-trend VERDICT must clear. Pre-stated here, never derived from the night
     being judged. Neither is a literature value, and neither claims to be. */
  var NADIR_TREND_MIN_N = 8;
  var NADIR_TREND_MIN_R2 = 0.25;
  function computeNadirTrend(desat) {
    if (!desat || !desat.events || desat.events.length < 4) return null;
    var nadirs = desat.events
      .filter(function (ev) {
        return ev && ev.nadir != null;
      })
      .map(function (ev) {
        return ev.nadir;
      });
    if (nadirs.length < 4) return null;
    var lr = linReg(nadirs);
    if (!lr) return null; // ∅ `linReg` refuses rather than publishing a zero slope
    /* A SLOPE SIGN IS NOT A TREND (residue 2026-11-11). This read `Worsening (REM-load)` off the
       sign of an OLS slope with no gate at all, and vigil's 2026-11-04 night published that verdict
       at r-squared 0.04 over 6 nadirs — a direction word over a scatter. The verdict now needs BOTH
       floors below, which are stated engineering floors and not literature values. Below either one
       the label says there is no clear trend, and the slope, the r-squared and the count still
       publish, so a reader can see why the verdict withheld: reduced confidence annotates, and only
       a discontinuity refuses. `nadirTrendGate` names the floor that bound. */
    var gate = nadirs.length < NADIR_TREND_MIN_N ? 'n<' + NADIR_TREND_MIN_N : lr.r2 < NADIR_TREND_MIN_R2 ? 'r2<' + NADIR_TREND_MIN_R2 : null;
    var dir = gate ? 'No clear trend' : lr.slope < -0.005 ? 'Worsening (REM-load)' : lr.slope > 0.005 ? 'Improving across night' : 'Stable';
    return { nadirTrendSlope: lr.slope, nadirTrendR2: lr.r2, nadirTrendN: nadirs.length, nadirTrendLabel: dir, nadirTrendGate: gate };
  }

  // ── 12. Desaturation Inter-Event Interval (IEI) ───────────────────
  /* ∅ AN EVENT WITH NO DURATION PLACES NO END ON THE CLOCK (§∅; residue
     `2026-11-26-oxydex-iei-absorbs-an-unmeasured-desat-duration`). The quiet interval runs from the
     previous event's END to the next event's start, which is what the registry cite states. An
     or-zero fallback on that duration read an unmeasured event as zero-length, so the gap grew into
     the whole start-to-start distance, and `ieiMeanSec`, `ieiSDsec` and `ieiCV` carried the surplus
     with no trace of which event was unmeasured. Such an interval describes nothing, so this reader
     drops it and counts it out of band beside the population it did use. A written 0 is a real
     duration and stays 0, which the controls pin.

     WHAT REACHES THIS: the detector always writes a number, because `durationSec` is arithmetic over
     sample indices (the `events.push` near oxydex-dsp.js:4532), and the consumer shape copies it
     (near oxydex-dsp.js:5579). The stored-summary path hands `obj.desatProfile` straight from a
     dropped JSON file (near oxydex-dsp.js:9181), so an event there carries whatever that file holds.
     `computeIEI` is also an exported surface on `OxyDSP`, so a caller builds its own events. */
  /* BOTH SHAPES REACH THIS READER (row
     `2026-11-26-the-iei-duration-reader-accepts-one-of-two-event-shapes`). The raw primitive emits
     `durationSec` (near oxydex-dsp.js:4538), and `computeDesaturationProfile` re-shapes its events
     to `duration` (near oxydex-dsp.js:5579). Reading `duration` alone answered null for every
     interval over the raw shape, so the whole metric read null while `ieiDurationAbsent` counted
     every interval — honest about the absence and wrong about the input. `computeSBII` reads both
     fields for the same reason, and it states that reason beside itself. */
  function desatDurSec(ev) {
    if (!ev) return null;
    var d = ev.durationSec != null ? ev.durationSec : ev.duration;
    return d != null && isFinite(d) ? d : null;
  }

  /* `rows` places both ends on the stamps and names the holes between them (OXY-L2). Without it (a
     stored summary, or a caller with events only) the row indexes are all there is, nothing says where
     the holes are, and `ieiAcrossHole` is null: not counted, which is not the same as none. */
  function computeIEI(desat, rows) {
    if (!desat || !desat.events || desat.events.length < 3) return null;
    var events = desat.events.filter(function (ev) {
      return ev && ev.startIdx != null;
    });
    if (events.length < 3) return null;
    var intervals = [];
    var durAbsent = 0;
    var holes = rows && rows.length ? _spo2HoleEnds(rows) : null;
    var step = holes ? _oxyRowStepMs(rows) : null;
    var crossed = 0;
    for (var i = 1; i < events.length; i++) {
      var prevDur = desatDurSec(events[i - 1]);
      if (prevDur == null) {
        durAbsent++; // the previous event places no end on the clock, so this interval is unmeasurable
        continue;
      }
      if (holes && _holeBetween(holes, events[i - 1].startIdx, events[i].startIdx)) {
        crossed++;
        continue;
      }
      var prevEnd = events[i - 1].endIdx != null ? events[i - 1].endIdx : events[i - 1].startIdx + prevDur;
      var gap = holes ? _rowSpanSec(rows, prevEnd, events[i].startIdx, step) : events[i].startIdx - (events[i - 1].startIdx + prevDur);
      if (gap > 0) intervals.push(gap);
    }
    var acrossHole = holes ? crossed : null;
    // Every interval unmeasurable leaves no metric. When holes took them, the report says so.
    if (!intervals.length) {
      if (!acrossHole) return null;
      return { ieiMeanSec: null, ieiSDsec: null, ieiCV: null, ieiLabel: null, ieiN: 0, ieiDurationAbsent: durAbsent, ieiAcrossHole: acrossHole, ieiReason: 'intervals-span-absent-spo2' };
    }
    var mean =
      intervals.reduce(function (a, b) {
        return a + b;
      }, 0) / intervals.length;
    var sd = Math.sqrt(
      intervals.reduce(function (a, b) {
        return a + (b - mean) * (b - mean);
      }, 0) / intervals.length
    );
    // One interval has no spread: its CV would read 0 and the label would say Regular.
    var spread = intervals.length >= 2;
    var cv = spread && mean > 0 ? +(sd / mean).toFixed(2) : null;
    return {
      ieiMeanSec: +mean.toFixed(1),
      ieiSDsec: spread ? +sd.toFixed(1) : null,
      ieiCV: cv,
      ieiLabel: _shapeLabel(intervals.length, cv === null ? null : cv < 0.3 ? 'Regular (PB/CS pattern)' : cv > 0.8 ? 'Highly variable (OA/mixed)' : 'Moderate variability'),
      // The population these three describe, and the intervals no duration placed on the clock.
      ieiN: intervals.length,
      ieiDurationAbsent: durAbsent,
      ieiAcrossHole: acrossHole
    };
  }

  // ── 13. Recovery Slope CV (consistency of arousal) ───────────────
  function computeRecoverySlopeCV(desat) {
    if (!desat || !desat.events || desat.events.length < 4) return null;
    var slopes = desat.events
      .filter(function (ev) {
        return ev && ev.recoverySlope != null && ev.recoverySlope > 0;
      })
      .map(function (ev) {
        return ev.recoverySlope;
      });
    if (slopes.length < 4) return null;
    var mean = slopes.length
      ? slopes.reduce(function (a, b) {
          return a + b;
        }, 0) / slopes.length
      : 0;
    if (mean === 0) return null;
    var sd = slopes.length
      ? Math.sqrt(
          slopes.reduce(function (a, b) {
            return a + (b - mean) * (b - mean);
          }, 0) / slopes.length
        )
      : 0;
    var cv = +(sd / mean).toFixed(3);
    return {
      recovSlopeMean: +mean.toFixed(3),
      recovSlopeSD: +sd.toFixed(3),
      recovSlopeCV: cv,
      recovSlopeN: slopes.length,
      recovSlopeCVlabel: _shapeLabel(slopes.length, cv > 0.6 ? 'High variability (inconsistent arousal)' : cv > 0.3 ? 'Moderate' : 'Consistent arousal')
    };
  }

  // ── 14. HR Nadir Clock Time ───────────────────────────────────────
  function computeHRNadirTime(rows) {
    var n = rows.length;
    if (n <= 600) return null; // need n > 2*WIN(=600) for ≥1 centered window — at n==600 the
    // loop ran zero times and minHR stayed Infinity (leaked to output)
    var WIN = 300;
    var minHR = Infinity,
      minIdx = -1;
    /* ∅ — the running window counts only the rows that CARRY a pulse, and a centre whose whole
       window is absent gets no mean at all. The old loop added `null` as 0 while still counting the
       row, so an unmeasured pulse dragged every window down and a night with no pulse column put
       the nadir at the FIRST evaluable centre with a smoothed HR of 0 — which the label then read
       as "Early nadir (good alignment)" (residue
       2026-11-08-an-all-empty-hr-column-publishes-zeros-in-the-oxydex-hr-family). */
    var wSum = 0,
      wCnt = 0;
    // Prime: load initial window for i=WIN (covers [0..2*WIN])
    for (var j = 0; j <= 2 * WIN && j < n; j++) {
      if (!_has(rows[j].hr)) continue;
      wSum += rows[j].hr;
      wCnt++;
    }
    for (var i = WIN; i < n - WIN; i++) {
      if (wCnt > 0) {
        var m = wSum / wCnt;
        if (m < minHR) {
          minHR = m;
          minIdx = i;
        }
      }
      // Advance window: add right edge rows[i+WIN+1], remove left edge rows[i-WIN]
      if (i + WIN + 1 < n && _has(rows[i + WIN + 1].hr)) {
        wSum += rows[i + WIN + 1].hr;
        wCnt++;
      }
      if (i - WIN >= 0 && _has(rows[i - WIN].hr)) {
        wSum -= rows[i - WIN].hr;
        wCnt--;
      }
    }
    // No evaluable centre means the night has no HR nadir to place in time.
    if (minIdx < 0 || !isFinite(minHR)) return null;
    var nadirMinFromStart = +(minIdx / 60).toFixed(0);
    var nadirFracOfNight = +(minIdx / n).toFixed(2);
    return {
      hrNadirMinFromStart: nadirMinFromStart,
      hrNadirFrac: nadirFracOfNight,
      hrNadirSmoothed: +minHR.toFixed(1),
      hrNadirLabel: nadirFracOfNight < 0.25 ? 'Early nadir (good alignment)' : nadirFracOfNight > 0.6 ? 'Late nadir (fragmented/REM)' : 'Mid-night (normal)',
      hrCoveredN: _countPresent(
        rows.map(function (r) {
          return r.hr;
        })
      ),
      hrSpanN: n
    };
  }

  // ── 15. SpO2 Nadir Clock Time ─────────────────────────────────────
  function computeSpO2NadirTime(rows, desat) {
    var n = rows.length;
    if (n < 600 || !desat || !desat.events || !desat.events.length) return null;
    // Find worst event by nadir
    var worst = desat.events.reduce(function (a, b) {
      if (!a) return b;
      if (!b) return a;
      return (a.nadir || 99) < (b.nadir || 99) ? a : b;
    }, null);
    if (!worst || worst.nadirIdx == null) return null;
    var frac = +(worst.nadirIdx / n).toFixed(2);
    var minFromStart = +(worst.nadirIdx / 60).toFixed(0);
    return {
      spo2NadirMinFromStart: minFromStart,
      spo2NadirFrac: frac,
      spo2NadirValue: worst.nadir,
      spo2NadirLabel: frac > 0.65 ? 'Late-night worst (REM-predominant)' : frac < 0.3 ? 'Early worst (supine/onset)' : 'Mid-night'
    };
  }

  // ── 16. RMSSD Arc (per-30min windows) ────────────────────────────
  function computeRMSSDarc(rows) {
    var n = rows.length;
    if (n < 1800) return null;
    var WIN = 1800; // 30-min windows
    var windows = [];
    /* ∅ The window RMSSD reads the same successive-difference rule as `computeHRV`: a pair must be
       adjacent in the ROW STREAM and one cadence apart, so a pair across removed motion rows is not a
       pair. The filter also asks for a finite heart rate, which the former `motion === 0` filter did
       not: `null - 58` is -58, so an absent reading entered the sum as a 58 bpm jump, a step of a whole
       pulse twice per hole — windows of 1.1 read 3.6 (Muse hunt A-27, #5797). The floor stays
       60, and it now reads the PAIRS a window holds instead of its sample count, because the pair
       count is the population of the value. A window under the floor states its absence as null, which
       the slope below already skips. */
    var _cad = _hrCadenceMs(rows);
    for (var i = 0; i + WIN <= n; i += WIN) {
      var _wi = _hrCleanWithIdx(rows.slice(i, i + WIN), function (r) {
        return r.motion === 0 && r.hr != null && isFinite(r.hr);
      });
      var _ws = _hrSuccessivePairs(_wi.clean, _wi.idx, _cad, null);
      if (_ws.pairs < 60) {
        windows.push(null);
        continue;
      }
      windows.push(+Math.sqrt(_ws.sumSq / _ws.pairs).toFixed(1));
    }
    // Build {x, y} pairs using actual window positions (not filtered indices) to preserve time axis
    var validXY = windows
      .map(function (v, i) {
        return v !== null ? { x: i, y: v } : null;
      })
      .filter(function (p) {
        return p !== null;
      });
    var valid = validXY.map(function (p) {
      return p.y;
    });
    if (valid.length < 2) return null;
    var lr = linReg(
      validXY.map(function (p) {
        return p.x;
      }),
      validXY.map(function (p) {
        return p.y;
      })
    );
    if (!lr) return null; // ∅ `linReg` refuses rather than publishing a zero slope
    var firstHalf = valid.slice(0, Math.floor(valid.length / 2));
    var lastHalf = valid.slice(Math.floor(valid.length / 2));
    var mFirst = +(
      firstHalf.reduce(function (a, b) {
        return a + b;
      }, 0) / firstHalf.length
    ).toFixed(1);
    var mLast = +(
      lastHalf.reduce(function (a, b) {
        return a + b;
      }, 0) / lastHalf.length
    ).toFixed(1);
    return {
      rmssdArcWindows: windows,
      rmssdArcSlope: lr.slope,
      rmssdArcR2: lr.r2,
      rmssdFirstHalf: mFirst,
      rmssdLastHalf: mLast,
      rmssdArcDelta: +(mLast - mFirst).toFixed(1),
      rmssdArcLabel: lr.slope < -0.2 ? 'Declining (REM/arousal load)' : lr.slope > 0.2 ? 'Rising (recovery/deep sleep)' : 'Flat'
    };
  }

  // ── 17. HR 50% Recovery Time Post-Spike ──────────────────────────
  function computeSpike50PctRecovery(rows, spikes) {
    if (!spikes || !spikes.length) return null;
    var times = [];
    spikes.forEach(function (sp) {
      if (!sp || sp.baseline == null || sp.peak == null) return;
      /* §∅ Skip a spike with no time, for the reason `computeSpikeDecay` above states: `(sp.mfm || 0)`
         read an absent stamp as midnight and searched the wrong +/- 300 s window. */
      if (sp.mfm == null || !isFinite(sp.mfm)) return;
      var amplitude = sp.peak - sp.baseline;
      if (amplitude <= 0) return;
      var halfTarget = sp.baseline + amplitude * 0.5;
      var peakIdx = -1;
      // Find peak near the spike timestamp (search within ±5min of spike time)
      var spMfm = sp.mfm;
      var startHr = rows.length > 0 ? rows[0].t.getUTCHours() * 60 + rows[0].t.getUTCMinutes() + rows[0].t.getUTCSeconds() / 60 : 0;
      var approxIdx = Math.round((spMfm - startHr) * 60);
      var searchStart = Math.max(0, approxIdx - 300);
      var searchEnd = Math.min(rows.length, approxIdx + 300);
      for (var i = searchStart; i < searchEnd; i++) {
        // Also missed by #3427. `>=` under-counts rather than fabricating (a hole is never the peak),
        // but guarded so the safety is a decision and not the coercion happening to fall the right way.
        if (_has(rows[i].hr) && rows[i].hr >= sp.peak - 2) {
          peakIdx = i;
          break;
        }
      }
      if (peakIdx < 0) return;
      for (var j = peakIdx + 1; j < Math.min(rows.length, peakIdx + 180); j++) {
        /* 🔴 `null <= halfTarget` IS TRUE, so the first hole after a spike read as 50 % recovery and
           the recovery time was measured to an unrecorded second. */
        if (_has(rows[j].hr) && rows[j].hr <= halfTarget) {
          times.push(j - peakIdx);
          break;
        }
      }
    });
    if (!times.length) return null;
    var mean = +(
      times.reduce(function (a, b) {
        return a + b;
      }, 0) / times.length
    ).toFixed(1);
    return { spike50PctRecovSec: mean, spike50PctRecovN: times.length, spike50PctLabel: mean > 60 ? 'Slow (sympathetic persistence)' : mean > 30 ? 'Moderate' : 'Fast (<30s, good vagal)' };
  }

  // ── 18. REM-Proxy & NREM-Deep Proxy Windows ──────────────────────
  /* ASLEEP / AWAKE PER 30-s EPOCH — the night's hypnogram from what an oximeter records (owner 2026-10-18).
     An O2Ring carries a 1 Hz pulse RATE and a motion column, not beat-to-beat intervals, so ECGDex's
     RMSSD + LF/HF staging cannot port. A 4-stage heuristic from rate + motion was built and judged
     first, against a criterion written before the run, over the 42 real nights >= 4 h:
       stage shares plausible   0 / 42  (Light ~85 %, REM ~5 %)       need >= 80 %
       Deep in first half       35 / 40 = 88 %                         need >= 70 %
       REM in second half       22 / 39 = 56 %  (a looser variant 48 %)  need >= 70 %
     REM placement was no better than chance, so the owner's fallback ships: two states only.
     Wake = SUSTAINED movement (moved in >= 3 of the 5 epochs centred here) or a pulse-rate surge
     > night median + 12 bpm with movement within one epoch. Before the first 10-min run of sleep and
     after the last, the epoch is Wake. Over the same 42 nights the median asleep share is 95.5 %
     (min 80.9 %): like any motion-led detector it reads quiet, still wake as asleep, so it over-counts
     sleep. Epochs are binned on tMs; an epoch with no motion reading is null (a gap), with or without
     a pulse, because each arm of the Wake rule reads motion. An unread motion value is unknown, never
     still (§∅). */
  function computeSleepWake(rows, t0Ms) {
    if (!rows || !rows.length || t0Ms == null) return null;
    var EP = 30000,
      last = null;
    for (var q = rows.length - 1; q >= 0; q--)
      if (rows[q] && rows[q].tMs != null) {
        last = rows[q].tMs;
        break;
      }
    if (last == null || last < t0Ms) return null;
    var nE = Math.floor((last - t0Ms) / EP) + 1;
    if (nE < 120 || nE > 48 * 120) return null; // < 1 h, or a broken stamp
    var hS = new Array(nE),
      hC = new Array(nE),
      mSeen = new Array(nE),
      mAny = new Array(nE),
      e,
      k;
    for (e = 0; e < nE; e++) hS[e] = hC[e] = mSeen[e] = 0;
    for (e = 0; e < nE; e++) mAny[e] = false;
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      if (!r || r.tMs == null) continue;
      e = Math.floor((r.tMs - t0Ms) / EP);
      if (e < 0 || e >= nE) continue;
      if (typeof r.hr === 'number' && r.hr >= 30 && r.hr <= 220) {
        hS[e] += r.hr;
        hC[e]++;
      }
      if (typeof r.motion === 'number' && isFinite(r.motion)) {
        mSeen[e]++;
        if (r.motion > 0) mAny[e] = true;
      }
    }
    /** @type {(number|null)[]} */
    var hr = [];
    /** @type {(boolean|null)[]} */
    var mv = [];
    /** @type {number[]} */
    var hs = [];
    for (e = 0; e < nE; e++) {
      var hv = hC[e] >= 15 ? hS[e] / hC[e] : null;
      hr.push(hv);
      mv.push(mSeen[e] >= 15 ? mAny[e] : null);
      if (hv != null) hs.push(hv);
    }
    if (!hs.length) return null;
    hs.sort(function (a, b) {
      return a - b;
    });
    var hrMed = hs[hs.length >> 1],
      st = new Array(nE);
    for (e = 0; e < nE; e++) {
      /* ∅ An epoch with a pulse and no motion value is null, not Asleep. Both arms of the Wake rule
         read motion (`k5`, and `near` for the surge), so such an epoch had no test (Tern #25055). */
      if (mv[e] == null) {
        st[e] = null;
        continue;
      }
      var k5 = 0,
        near = false;
      for (k = -2; k <= 2; k++) {
        if (mv[e + k] === true) {
          k5++;
          if (k >= -1 && k <= 1) near = true;
        }
      }
      var he = hr[e];
      st[e] = k5 >= 3 || (he != null && he > hrMed + 12 && near) ? 'Wake' : 'Asleep';
    }
    /* ∅ No epoch had a motion reading, so no epoch had a test: no strip, never 0 asleep and 0 awake. */
    if (
      !st.some(function (x) {
        return x != null;
      })
    )
      return null;
    // first and last 10-min (20-epoch) run of sleep: outside them the epoch is Wake
    var on = -1,
      off = -1,
      c = 0;
    for (e = 0; e < nE && on < 0; e++) {
      c = st[e] === 'Asleep' ? c + 1 : 0;
      if (c >= 20) on = e - 19;
    }
    c = 0;
    for (e = nE - 1; e >= 0 && off < 0; e--) {
      c = st[e] === 'Asleep' ? c + 1 : 0;
      if (c >= 20) off = e + 19;
    }
    for (e = 0; e < nE; e++) if (st[e] != null && (on < 0 || e < on || e > off)) st[e] = 'Wake';
    // compact: one segment per run of one state; a null run is a gap
    var segs = [],
      asleep = 0,
      wake = 0;
    for (e = 0; e < nE; e++) {
      if (st[e] === 'Asleep') asleep++;
      else if (st[e] === 'Wake') wake++;
      if (!segs.length || segs[segs.length - 1].stage !== st[e]) segs.push({ tMin: e / 2, stage: st[e] });
    }
    return {
      method: 'motion+pulse-rate heuristic, 2 states',
      epochSec: 30,
      nEpochs: nE,
      segments: segs,
      asleepMin: asleep / 2,
      wakeMin: wake / 2,
      onsetMin: on < 0 ? null : on / 2,
      finalWakeMin: on < 0 ? null : (off + 1) / 2
    };
  }

  function computeSleepStageProxy(rows) {
    var n = rows.length;
    if (n < 1800) return null;
    var WIN = 120; // 2-min windows
    /* Pre-stated: a window classifies only when at least this share of its heart rates was MEASURED.
       See the note at the guard below for why a floor is needed and why it is not fitted. */
    var STAGE_MIN_HR_COVERAGE = 0.9;
    /* ∅ the HR half of ABSENCE-SURVEY 12fb862b4f54, which fixed the motion half of this same
       function. `hrAll.reduce((a, b) => a + b)` coerces every null to 0, so a night with no measured
       heart rate produced `hrMean` 0, `segMean` 0 and `segSD` 0. The REM test then read
       `0 < 3 && 0 > -5 && 0 < 5` — TRUE for every still window — and the NREM-deep test read
       `0 < -6`, false for every window. So every still window was published as REM over a channel
       nobody measured. Measured on the real night `...20260503210952` at n=26998: `remProxyPct`
       80.9 with HR, 89.8 with `hr` nulled in every row. That night already read `plausible: false`,
       so the implausibility note masked the move; a night under the 30 % ceiling would have
       published `plausible: true` over absent HR. The mean is now taken over the samples that
       EXIST, which is byte-identical on a night whose every row carries HR. */
    var hrAll = rows.map(function (r) {
      return r.hr;
    });
    var _hrAllAvg = _avgPresent(hrAll);
    if (!_hrAllAvg) return null;
    var hrMean = _hrAllAvg.mean;
    var remSec = 0,
      nremDeepSec = 0,
      classified = 0;
    /* ∅ the two guards below drop a window for two DIFFERENT absences, and the output used to
       name neither. Count each one under its own name, because a borrowed reason is not a reason. */
    var offered = 0,
      motionAbsentWindows = 0,
      hrSparseWindows = 0;
    for (var i = WIN; i < n - WIN; i += WIN) {
      offered++;
      var seg = rows.slice(i, i + WIN);
      // ∅ ABSENCE-SURVEY 12fb862b4f54: a window with an UNREAD motion value is neither still nor moving — it
      // cannot be classified. With none classifiable (no motion column at all), `remPct` was published as 0.0,
      // "Low REM estimate", plausible: a stage estimate over windows nobody looked at.
      if (
        !seg.every(function (r) {
          return r.motion != null && isFinite(r.motion);
        })
      ) {
        motionAbsentWindows++;
        continue;
      }
      /* ∅ a window whose heart rate nobody measured cannot be classified either, and the criterion
         below is BUILT from HR. It takes the same path as the motion guard above, and before
         `classified++`, so a night with no measured HR reaches `classified === 0` and refuses.
         ⚠️ IT DOES NOT COPY THE MOTION GUARD'S `every`, and the first version of this fix did.
         Measured on the real night `...20260503210952`: nulling 1 HR sample in 97 (291 of 26998,
         1.1 %) made EVERY 120 s window hold one unread sample, so an `every` guard skipped all of
         them, `classified` reached 0 and the whole stage split refused. That is the owner's
         2026-09-17 ruling inverted — 1.1 % of samples missing is reduced COVERAGE, which annotates.
         `every` is right for motion, whose test is `every(motion === 0)`: one unread sample makes
         "was this window still?" unanswerable. A mean and an SD are not that kind of question, so
         HR follows the convention this file already states for SpO2 (see the `nSpo2` notes): the
         statistic is taken over the samples that EXIST, with the MEASURED count as its denominator. */
      var hr = seg.map(function (r) {
        return r.hr;
      });
      var _segAvg = _avgPresent(hr);
      /* The floor is PRE-STATED and is not fitted to any night: the `segSD < 3` and `±5 bpm`
         thresholds below were calibrated on FULL 120 s windows, so the statistic must rest on
         substantially the whole window. Without a floor a window holding 2 measured samples scores
         `segSD` near 0 and fires REM on almost nothing, which re-creates the fabrication this block
         exists to stop. It is a coverage requirement, never a threshold read off the values it
         judges (§🧾), and it is the same purpose `_FFT_MIN_COVERAGE` serves in this file. */
      if (!_segAvg || _segAvg.n < WIN * STAGE_MIN_HR_COVERAGE) {
        hrSparseWindows++;
        continue;
      }
      classified++;
      var still = seg.every(function (r) {
        return r.motion === 0;
      });
      if (!still) continue;
      var segMean = _segAvg.mean;
      var segSD = /** @type {number} */ (_sdPresent(hr));
      // NREM deep proxy (evaluated first for mutual exclusion): low motion, HR well below mean
      if (segSD < 4 && segMean < hrMean - 6) {
        nremDeepSec += WIN;
      }
      // REM proxy: low motion, low SD, HR near mean (explicitly exclude NREM-Deep windows)
      else if (segSD < 3 && segMean > hrMean - 5 && segMean < hrMean + 5) remSec += WIN;
    }
    /* PLAUSIBILITY GATE (DEEP-AUDIT-2026-07-11 §7).
       These criteria ("still + low HR SD + HR near the night mean") describe the bulk of quiet sleep, not
       REM — REM shows INCREASED heart-rate variability. On the committed corpus the proxy therefore fires
       on most of the night: all 39 real O2Ring nights return 39.6–87.8 % "REM" (median 77.5 %), against a
       physiological norm of ~20–25 %. Every one of them used to render as KPI colour "good" and be exported
       to the Integrator as a comparable single-signal estimate.
       Re-deriving an oximetry REM detector is research, not an audit fix. What the node MUST NOT do is
       assert an impossible number as a healthy finding: past the ceiling, the estimator has failed, and the
       output is reported as IMPLAUSIBLE rather than as a high-REM night. This is the node-side half of
       INTEGRATOR-FUSION-ISSUES §T2 — which was marked ✅ but only ever shipped the Integrator half, so a
       STANDALONE OxyDex user (the common case — every Dex runs alone) saw the bare number with nothing to
       disagree with it. */
    var REM_CEILING_PCT = 30; // adult REM ≈ 20–25 % of sleep; >30 % of the RECORDING is not physiological
    /* ∅ no window could be classified, so there is nothing to report — including the all-HR-absent
       night, which reaches here with every window skipped. The night-level reason is in
       `stats.hrColumnAbsent`. */
    if (classified === 0) return null;
    var remPct = +((remSec / n) * 100).toFixed(1);
    var deepPct = +((nremDeepSec / n) * 100).toFixed(1);
    var remPlausible = remPct <= REM_CEILING_PCT;
    var out = {
      remProxySec: remSec,
      remProxyMin: +(remSec / 60).toFixed(0),
      remProxyPct: remPct,
      nremDeepSec: nremDeepSec,
      nremDeepMin: +(nremDeepSec / 60).toFixed(0),
      nremDeepPct: deepPct,
      // the honest self-assessment the Integrator (and a standalone user) can read
      plausible: remPlausible,
      plausibilityNote: remPlausible
        ? null
        : 'REM proxy implausible (' + remPct + '% of the recording; physiological ≈20–25%) — the HR-stability estimator over-fires on quiet sleep. Not a high-REM night; treat as unreliable.',
      remProxyLabel: !remPlausible ? 'Implausible — estimator unreliable' : remSec / 60 < 45 ? 'Low REM estimate (<45min)' : remSec / 60 > 90 ? 'High REM estimate (>90min)' : 'Normal',
      nremDeepLabel: nremDeepSec / 60 < 30 ? 'Low deep sleep estimate' : nremDeepSec / 60 > 90 ? 'Good deep sleep estimate' : 'Moderate'
    };
    /* ∅ REDUCED COVERAGE ANNOTATES (owner, 2026-09-17): a night that lost HR samples rests its
       stage split on fewer windows than the recording offered, and a reader must be able to SEE
       that rather than infer it. `hrCoveredN` / `hrSpanN` are the pair #4689 gave every other HR
       consumer in this file, so this carries one convention rather than a second one, and
       `classifiedWindows` says what the split itself rests on. Conditional assignment, the
       EXPORT-INVARIANCE convention used throughout this file, so a night whose every row carries a
       pulse exports byte-identically.
       The gap had two halves, and the MOTION half is now carried below. */
    if (_hrAllAvg.n < n) {
      out.hrCoveredN = _hrAllAvg.n;
      out.hrSpanN = n;
    }
    /* ∅ REDUCED COVERAGE ANNOTATES, the second half. `classifiedWindows` used to sit in the block
       above, so it reached a reader only when the HR COLUMN held an absent sample. A night with a
       complete HR column and an absent motion column skipped windows and published no key at all.
       The condition is now the UNION: the sample-level absence that published it before, or a
       window-level skip. Nothing main publishes disappears. `offeredWindows` travels beside it,
       because a bare `classifiedWindows` of 226 does not say whether 2 windows went unexamined or
       2000, and `motionAbsentWindows` plus `hrSparseWindows` say WHICH absence dropped them.
       Measured 2026-11-09 over 49 O2Ring CSV nights: 0 nights skip a window for motion, 5 skip 1
       or 2 windows for sparse HR, and the committed `_gap` and `_lossy` files examine 74 % and
       83 % of their windows. Those two publish `remProxyPct` 50.0 and 56.7, against 69.8 and 70.8
       over the span they examined, so the dilution reaches 19.8 points with no key naming it.
       ⚠ THE DENOMINATOR OF `remProxyPct` STAYS `n`, THE WHOLE RECORDING. It is the metric's
       definition, not an absence: on a night that examines EVERY window the two denominators still
       differ by 2.3 points, because the loop never offers the first window, the last window or the
       tail remainder. `REM_CEILING_PCT` is pre-stated against the recording, and
       `integrator-dsp.js` reads `remProxyPct / 100` as `remFraction`. A new denominator is a
       change of a metric's identity (§📦 MAJOR), and it needs its own brief.
       NOT FIXED HERE: no floor guards the examined share. A night that classifies 3 of 228 windows
       still publishes a share of the recording. A floor read off this corpus would be fitted to the
       data it judges (§🧾), so the floor needs a pre-stated value nobody has stated. */
    if (_hrAllAvg.n < n || classified < offered) {
      out.classifiedWindows = classified;
      out.offeredWindows = offered;
      out.motionAbsentWindows = motionAbsentWindows;
      out.hrSparseWindows = hrSparseWindows;
    }
    return out;
  }

  // ═══════════════════════════════════════════════════════════════════
  // v20.7 EXTENSION: VO2max Estimate + BP Projection
  // ═══════════════════════════════════════════════════════════════════
  // Both are ESTIMATES from surrogate markers — not clinical measurements.
  // For informational / trend-tracking only. Consult a physician for
  // clinical interpretation.

  // ── computeVO2maxEstimate ─────────────────────────────────────────
  // Inputs: hrFloor (nocturnal HR min, proxy for HRrest),
  //         maxHr (nocturnal max, less reliable than exercise HRmax),
  //         dfa (DFA α1), rmssd, age (optional, defaults 45)
  // Formula: Uth-Sørensen (2004): VO2max = 15.3 × (HRmax/HRrest)
  // Confidence: high if HRfloor plausible (40-65), low if maxHr noisy
  /* THE LIMITS OF THE PERSON (board #29280, section 2). A beta blocker, atrial fibrillation or an age below 18
     takes the meaning from the VO₂ estimate, the zones or the readiness score. The number is then null, and the
     record holds ONE neutral reason. The words name a medicine or a diagnosis, and this record goes into the
     exported file, so the page makes the words from the profile of today (`oxyShownNight`, Tern #29445). */
  // `lim` is optional: the limits of one night, where an ECG screen of that night counts too.
  var LIMIT_REASON = 'profile-limit';
  function _oxyRefusal(key, lim) {
    var L = lim || _ui.profileLimits(),
      r = L && L[key];
    return !!r && r.action === 'refuse';
  }
  function oxyLimitVo2(v, lim) {
    return v && _oxyRefusal('vo2', lim) ? { vo2est: null, vo2Low: null, vo2High: null, hrRest: v.hrRest != null ? v.hrRest : null, hrMax: null, absentReason: LIMIT_REASON } : v;
  }
  function oxyLimitKarv(k, lim) {
    if (!k) return k;
    var L = lim || _ui.profileLimits();
    if (_oxyRefusal('zones', lim))
      k = Object.assign({}, k, { hrMax: null, hrr: null, zones: null, allZones: [], recZones: [], mafHR: null, mafAdj: null, lthr: null, lthrNote: null, zonesReason: LIMIT_REASON });
    // The MAF rate comes from the age alone, so an entered highest rate does not repair it for a beta blocker.
    if (_oxyMafRefused(L) && k.mafHR != null) k = Object.assign({}, k, { mafHR: null, mafAdj: null });
    if (_oxyRefusal('hrvScore', lim))
      k = Object.assign({}, k, {
        readiness: null,
        readinessBasis: null,
        readinessDriver: null,
        readinessTier: null,
        readinessColor: 'neutral',
        scores: null,
        trainingNote: null,
        readinessReason: LIMIT_REASON
      });
    return k;
  }
  function _oxyMafRefused(L) {
    return !!(
      L &&
      L.heartRate &&
      L.heartRate.reasons.some(function (r) {
        return r.why === 'beta-blocker';
      })
    );
  }
  /* EACH NUMBER THAT A LIMIT REFUSES, ONE TABLE for the page and for the exported file. A row is
     [path in the night, path in the exported night]. The spike rows stand under `hrv`: a spike is a rise of the
     pulse in a few seconds, and in atrial fibrillation the pulse makes such a rise with no arousal. */
  var OXY_LIMIT_PATHS = {
    vo2: [
      ['vo2est.vo2est', 'newMetrics.vo2est.vo2est'],
      ['vo2est.vo2Low', 'newMetrics.vo2est.vo2Low'],
      ['vo2est.vo2High', 'newMetrics.vo2est.vo2High'],
      ['vo2est.hrMax', 'newMetrics.vo2est.hrMax']
    ],
    zones: [
      ['karv.zones', 'newMetrics.karv.zones'],
      ['karv.allZones', 'newMetrics.karv.allZones'],
      ['karv.recZones', 'newMetrics.karv.recZones'],
      ['karv.hrMax', 'newMetrics.karv.hrMax'],
      ['karv.hrr', 'newMetrics.karv.hrr'],
      ['karv.lthr', 'newMetrics.karv.lthr'],
      ['karv.lthrNote', 'newMetrics.karv.lthrNote'],
      ['karv.mafHR', 'newMetrics.karv.mafHR'],
      ['karv.mafAdj', 'newMetrics.karv.mafAdj']
    ],
    maf: [
      ['karv.mafHR', 'newMetrics.karv.mafHR'],
      ['karv.mafAdj', 'newMetrics.karv.mafAdj']
    ],
    hrvScore: [
      ['karv.readiness', 'newMetrics.karv.readiness'],
      ['karv.readinessBasis', 'newMetrics.karv.readinessBasis'],
      ['karv.readinessDriver', 'newMetrics.karv.readinessDriver'],
      ['karv.readinessTier', 'newMetrics.karv.readinessTier'],
      ['karv.scores', 'newMetrics.karv.scores'],
      ['karv.trainingNote', 'newMetrics.karv.trainingNote']
    ],
    hrv: [
      ['hrv.hrSdnn', 'hrv.hrSdnn'],
      ['hrv.hrSdnnProxy', 'hrv.hrSdnnProxy'],
      ['hrv.sdsd', 'hrv.sdsd'],
      ['hrv.pnn3', 'hrv.pnn3'],
      ['hrv.rmssd', 'hrv.rmssd'],
      ['hrv.rsaProxy', 'hrv.rsaProxy'],
      ['hrAdv.rmssd', 'hrAdvanced.rmssd'],
      ['hrAdv.hrIQR', 'hrAdvanced.hrIQR'],
      ['hrProf.decCapacity', 'hrProfile.decCapacity'],
      ['hrProf.apEn', 'hrProfile.apEn'],
      ['poincare', 'newMetrics.poincare'],
      ['respRate', 'newMetrics.respRate'],
      ['hrFreq', 'newMetrics.hrFreqBands'],
      ['rmssdArc', 'newMetrics.rmssdArc'],
      ['hrCV', 'newMetrics.hrCV'],
      ['hrAsym', 'newMetrics.hrAsymmetry'],
      ['hrEnt', 'research.hrEnt'],
      // The stage estimates read the spread of the pulse, and the dip reads its slow and its fast parts.
      ['stageProxy', 'newMetrics.stageProxy'],
      [null, 'ecgFusion.stageProxyContext'],
      ['hrnDip', 'research.hrnDip'],
      ['rolling.intraNightNSI', 'research.rolling.intraNightNSI'],
      ['spikes', 'hr_spikes'],
      ['period', 'research.period'],
      ['spkDecay', 'newMetrics.spikeDecay'],
      ['o2hrEff', 'newMetrics.o2hrEff'],
      ['spkUnder', 'newMetrics.spikeUndershoot'],
      ['spkRise', 'newMetrics.spikeRiseRate'],
      ['spk50Rec', 'newMetrics.spk50Rec'],
      ['ssi', 'research.ssi'],
      ['cross.autoArousalIdx', 'crossSignal.autoArousalIdx'],
      ['cross.divergeCount', 'crossSignal.divergeCount'],
      ['cross.divergePct', 'crossSignal.divergePct'],
      ['comp.nsi', 'composite.nsi'],
      ['comp.nsiComponents', 'composite.nsiComponents'],
      ['comp.sfi', 'composite.sfi'],
      ['comp.couplingScore', 'composite.couplingScore'],
      ['summary', 'summary'],
      ['flags', 'flags'],
      [null, 'ecgFusion.realHRV.rmssd'],
      [null, 'ecgFusion.realHRV.sdnn'],
      [null, 'ecgFusion.realHRV.pnn50']
    ],
    hrApnea: [
      [null, 'ecgFusion.ecgApnea'],
      [null, 'ecgFusion.respRateInstability']
    ],
    lapat: [
      ['ahiEst.ahiLapatA2a', 'research.ahiEst.ahiLapatA2a'],
      ['ahiEst.ahiODI4', 'research.ahiEst.ahiODI4'],
      ['ahiEst.ahiKulkas', 'research.ahiEst.ahiKulkas']
    ],
    classes: [
      ['stab.grade', 'sleepStability.grade'],
      ['sbii.sbiiQ', 'sbii.sbiiQ'],
      ['pred3p.pred3pQ', 'pred3p.pred3pQ'],
      ['summary', 'summary'],
      ['flags', 'flags']
    ]
  };
  // A copy of the night with null at each path of one group. A part that the night does not have stays absent.
  function oxyWithout(n, group) {
    var v = Object.assign({}, n);
    OXY_LIMIT_PATHS[group].forEach(function (row) {
      var p = row[0] ? row[0].split('.') : [];
      if (p.length === 1 && p[0] !== 'summary' && p[0] !== 'flags') v[p[0]] = null;
      else if (p.length === 2 && v[p[0]]) {
        var o = {};
        o[p[1]] = null;
        v[p[0]] = Object.assign({}, v[p[0]], o);
      }
    });
    return v;
  }
  /* The block of the exported night: the raw values stay in the file, and this list names each one that the
     profile refused. It has one neutral reason and no word about the cause. No limit gives no block. */
  function oxyProfileLimitBlock(lim, before) {
    var out = before && Array.isArray(before.refused) ? before.refused.slice() : [];
    if (lim) {
      var groups = ['vo2', 'zones', 'hrvScore', 'hrv', 'hrApnea', 'lapat'].filter(function (k) {
        return _oxyRefusal(k, lim);
      });
      if (_oxyMafRefused(lim)) groups.push('maf');
      if (lim.oximetry && !lim.oximetry.classOk) groups.push('classes');
      groups.forEach(function (g) {
        OXY_LIMIT_PATHS[g].forEach(function (row) {
          if (out.indexOf(row[1]) < 0) out.push(row[1]);
        });
      });
    }
    return out.length ? { reason: LIMIT_REASON, refused: out } : null;
  }
  /* A finding of the summary can come from a refused number. It leaves the list, and the score and the sentence
     are made again from the findings that stay. A summary with no such finding does not change. */
  function oxySummaryWithout(v, keys) {
    var s = v.summary;
    if (!s || !Array.isArray(s.ranked)) return s;
    var ranked = s.ranked.filter(function (m) {
      return !m || keys.indexOf(m.key) < 0;
    });
    return ranked.length === s.ranked.length ? s : _oxySummaryOf(v, ranked);
  }
  /* The default age is the one of the shared profile (`DEFAULT_AGE` in dex-profile.js). It is a
     placeholder with no source of its own, so each number from it says "assumed". The value was 49,
     and nobody could name a source for that. A leg holds the values equal. */
  var OX_DEFAULT_AGE = 42;
  /* ONE HIGHEST RATE. A rate that the user entered (above 100) comes first, and the age formula is second. The
     load of a night and the zones used the age formula also when a measured rate stood in the profile. */
  function oxyHrMaxOf(age, ageAssumed) {
    var e = UP && UP.hrmaxOverride > 100 ? UP.hrmaxOverride : null;
    return e != null
      ? { v: e, source: 'your entry', entered: true }
      : { v: Math.round(208 - 0.7 * age), source: 'Age formula (Tanaka 2001)' + (ageAssumed ? ' · age ' + age + ' assumed' : ''), entered: false };
  }
  function oxyVo2Label(vo2, age, ageAssumed) {
    return vo2 >= 42 ? 'Top-25% for age ' + age + (ageAssumed ? ' (assumed)' : '') : vo2 >= 35 ? 'Above average' : vo2 >= 30 ? 'Average' : 'Below average';
  }

  // `ageGiven` === false: the caller passes a default age that nobody entered.
  function computeVO2maxEstimate(rows, hrv, dfa, hrNadirT, age, ageGiven) {
    if (!hrv) return null;
    var n = rows.length;
    if (n < 1800) return null; // need ≥1hr recording

    // ∅ ABSENCE-SURVEY d465645b6edd: an unentered age is an ASSUMPTION, not a measurement. The estimate is kept
    // (reduced coverage annotates) but names the assumed age, carries `ageAssumed`, and loses confidence.
    var ageAssumed = !(age > 0) || ageGiven === false;
    if (!(age > 0)) age = OX_DEFAULT_AGE;

    // ── Step 1: HRrest proxy = nocturnal HR floor ──────────────────
    // Use 5th percentile of motion-free HR as proxy (more robust than absolute min)
    var stillHR = rows
      .filter(function (r) {
        // `null > 30` is false, so an absent HR is already excluded from the still-HR pool — guarded
        // explicitly so the exclusion is a decision, not a side effect of the comparison direction.
        return r.motion === 0 && _has(r.hr) && r.hr > 30 && r.hr < 120;
      })
      .map(function (r) {
        return r.hr;
      })
      .sort(function (a, b) {
        return a - b;
      });
    if (stillHR.length < 60) return null;

    var p5idx = Math.floor(0.05 * stillHR.length);
    var hrRestNocturnal = stillHR[p5idx]; // 5th percentile nocturnal still HR
    // Prefer manually entered awake resting HR (more accurate for Uth-Sørensen)
    // Nocturnal HR underestimates true resting HR by ~10-15 bpm, inflating VO2max
    var hrRest = UP && UP.hrRestOverride && UP.hrRestOverride > 30 && UP.hrRestOverride < 100 ? UP.hrRestOverride : hrRestNocturnal;

    // Sanity gate: physiologically plausible HRrest
    if (hrRest < 30 || hrRest > 100) return null;

    // ── Step 2: HRmax estimate ─────────────────────────────────────
    // Tanaka 2001: HRmax = 208 - 0.7 × age  (SD ≈ 7 bpm)
    // The highest rate of a night is NOT an exercise HRmax, so it is not used here.
    var _hm = oxyHrMaxOf(age, ageAssumed),
      hrMax = _hm.v,
      hrMaxSource = _hm.source;

    // ── Step 3: VO2max — Uth-Sørensen formula ─────────────────────
    // VO2max (ml/kg/min) = 15.3 × (HRmax / HRrest)
    var vo2raw = hrRest && hrRest > 0 ? +(15.3 * (hrMax / hrRest)).toFixed(1) : 0;

    // ── Step 4: DFA α1 modifier ───────────────────────────────────
    // DFA α1 < 0.75 = aerobic training adaptation → small upward adj
    // DFA α1 > 1.0  = sedentary / high load → small downward adj
    var dfaAdj = 0;
    var dfaNote = 'DFA α1 computed on SpO₂ (not HR) — SpO₂ DFA is always >1.0 at short scales; HR-DFA sedentary thresholds do not apply. Adjustment disabled.';
    // NOTE: DFA adjustment removed — SpO₂ short-scale DFA is systematically >1.0
    // regardless of fitness; applying HR-DFA clinical thresholds here is a misapplication.

    // ── Step 5: RMSSD modifier ────────────────────────────────────
    // Higher RMSSD → higher parasympathetic tone → aerobically fitter
    // Regression: each 10ms RMSSD above 30ms adds ~0.5 VO2 unit (approximate)
    // NOTE: hrv.rmssd is a 1Hz proxy in bpm, NOT ms.
    // At sleep HR ~53 bpm: 1 bpm ≈ 21ms, so 30ms ≈ 1.4 bpm; 0.05/ms × 21ms/bpm ≈ 1.05/bpm
    var rmssdAdj = 0,
      rmssdNote = '';
    if (hrv.rmssd != null) {
      var rmssdDelta = hrv.rmssd - 1.4; // reference: 30ms ≈ 1.4 bpm at HR~53
      rmssdAdj = +(rmssdDelta * 1.05).toFixed(1); // 0.05/ms × ~21ms/bpm ≈ 1.05/bpm
      rmssdAdj = Math.max(-3, Math.min(3, rmssdAdj)); // cap ±3
      rmssdNote = 'RMSSD ' + hrv.rmssd + 'bpm (1Hz proxy) → adj ' + (rmssdAdj >= 0 ? '+' : '') + rmssdAdj;
    }

    var vo2est = +(vo2raw + dfaAdj + rmssdAdj).toFixed(1);

    // ── Step 6: Population percentile — age & sex adjusted (ACSM norms) ─
    var vo2Category,
      vo2Pct,
      vo2Assumed = null; // the profile facts that nobody entered; null when no tier was read
    // upVO2category lives in oxydex-profile.js (a UI sibling); it IS loaded in the standalone
    // bundle (so this stays byte-identical there). Guard it so the headless compute() path —
    // co-loaded WITHOUT the profile module (signal-orchestrate §3) — doesn't throw; vo2Category
    // then stays null, harmless because the whole vo2est block is profile-coupled + strip-listed.
    var _vc = _ui.upVO2category(vo2est); // uses UP.age and UP.sex
    if (_vc) {
      vo2Category = _vc.label != null ? _vc.label : _vc.cat + ' (' + _vc.pct + ')';
      vo2Pct = _vc.pct;
      vo2Assumed = _vc.assumed || null;
    } else {
      vo2Category = 'Unknown';
      vo2Pct = '—';
    }

    // ── Step 8: SEE and range ─────────────────────────────────────
    // THE ±10.8 BAND IS OURS, NOT UTH'S (corrected 2026-11-29).
    // Uth-Sørensen 2004 reports a standard error of the estimate of 2.7 ml/kg/min against a
    // MEASURED HRmax and 4.7 ml/kg/min against an AGE-PREDICTED one, in 46 well-trained men.
    // The paper carries no ±10.8, no ±5.4, and no figure for a general population; the earlier
    // comment here attributed all three to it, and also a cohort of n=132 that is not the paper's.
    // The ±10.8 below is this app's own conservative band: the estimate runs on a NOCTURNAL
    // 5th-percentile HRrest in an untrained population, both outside the paper's cohort, so the
    // paper's SEE does not transfer. Cite Uth for the 15.3 × HRmax/HRrest form only.
    var see = 10.8; // this app's own band — NOT a figure from Uth
    var vo2Low = +(vo2est - see).toFixed(1);
    var vo2High = +(vo2est + see).toFixed(1);

    return oxyLimitVo2({
      vo2est: vo2est,
      vo2Low: vo2Low,
      vo2High: vo2High,
      vo2Category: vo2Category,
      vo2Pct: vo2Pct,
      vo2Assumed: vo2Assumed,
      hrRest: hrRest,
      hrMax: hrMax,
      hrMaxSource: hrMaxSource,
      see: see,
      dfaAdj: dfaAdj,
      dfaNote: dfaNote,
      rmssdAdj: rmssdAdj,
      rmssdNote: rmssdNote,
      formula: 'Uth-Sørensen 2004 (VO2max = 15.3 × HRmax/HRrest)',
      label: oxyVo2Label(vo2est, age, ageAssumed),
      ageAssumed: ageAssumed,
      disclaimer: 'Surrogate estimate ±10.8 ml/kg/min — a band this app sets itself, not a figure from Uth 2004, which reports an SEE of 2.7–4.7 ml/kg/min in 46 well-trained men. Trend tracking only.'
    });
  }

  // computeBPProjection REMOVED 2026-06-21 (external-review WP-A) — cuffless BP from
  // sleep oximetry is indefensible; bpProj is now hard-null. No caller remains.

  // ═══════════════════════════════════════════════════════════════════
  // computeKarvonenZones — Karvonen Heart Rate Reserve training zones
  // + Next-Day Training Readiness score derived from sleep quality
  // ═══════════════════════════════════════════════════════════════════
  // Karvonen formula: THR = (HRmax − HRrest) × %intensity + HRrest
  // HRmax via Tanaka 2001: 208 − 0.7 × age
  // HRrest: nocturnal 5th-percentile still HR (computed in VO2max fn)
  // Zone boundaries: American College of Sports Medicine (ACSM) 2022
  //   Z1 Recovery  50–60% HRR
  //   Z2 Base/Aerobic  60–70% HRR
  //   Z3 Tempo     70–80% HRR
  //   Z4 Threshold 80–90% HRR
  //   Z5 VO2max    90–100% HRR
  // Next-Day Readiness: composite of SpO2 quality, HRV, sleep duration,
  //   hypoxic load, RMSSD, and HR floor — scaled 0–100
  function computeKarvonenZones(rows, hrv, vo2est, odi4, hypDose, sleepArch, stageProxy, age, durationMinHint, ageGiven) {
    if (!hrv) return null;
    var n = rows ? rows.length : 0;
    // Only require rows if we can't get hrRest from profile override or stored vo2est
    var hasHrRestSource = (UP && UP.hrRestOverride && UP.hrRestOverride > 30 && UP.hrRestOverride < 100) || (vo2est && vo2est.hrRest);
    if (!hasHrRestSource && n < 3600) return null;

    /* ∅ an unentered age is an ASSUMPTION, not a measurement. `age || 49` published five zones, a
       readiness tier, a MAF ceiling and an LTHR over a silent default, and the return named no age
       at all, so no surface could say the number rested on one. This mirrors `computeVO2maxEstimate`
       above: the estimate is KEPT (reduced coverage annotates), it names the age it used and it
       carries `ageAssumed`. */
    var ageAssumed = !(age > 0) || ageGiven === false;
    if (!(age > 0)) age = OX_DEFAULT_AGE;

    // ── HRrest: prefer manual entry, then vo2est, then recompute ──
    var hrRest;
    if (UP && UP.hrRestOverride && UP.hrRestOverride > 30 && UP.hrRestOverride < 100) {
      hrRest = UP.hrRestOverride; // manually entered awake resting HR
    } else if (vo2est && vo2est.hrRest) {
      hrRest = vo2est.hrRest;
    } else {
      if (!rows || rows.length < 60) return null;
      var stillHR = rows
        .filter(function (r) {
          // `null > 30` is false, so an absent HR is already excluded from the still-HR pool — guarded
          // explicitly so the exclusion is a decision, not a side effect of the comparison direction.
          return r.motion === 0 && _has(r.hr) && r.hr > 30 && r.hr < 120;
        })
        .map(function (r) {
          return r.hr;
        })
        .sort(function (a, b) {
          return a - b;
        });
      if (stillHR.length < 60) return null;
      hrRest = stillHR[Math.floor(0.05 * stillHR.length)];
    }
    if (hrRest < 30 || hrRest > 80) return null;

    // ── HRmax: the entry of the user, else Tanaka ─────────────────
    var _hm = oxyHrMaxOf(age, ageAssumed),
      hrMax = _hm.v;
    var hrr = hrMax - hrRest; // Heart Rate Reserve

    // ── Zone boundaries (Karvonen) ────────────────────────────────
    function zone(pctLow, pctHigh) {
      return {
        low: Math.round(hrr * pctLow + hrRest),
        high: Math.round(hrr * pctHigh + hrRest)
      };
    }
    var zones = {
      z1: zone(0.5, 0.6),
      z2: zone(0.6, 0.7),
      z3: zone(0.7, 0.8),
      z4: zone(0.8, 0.9),
      z5: zone(0.9, 1.0)
    };
    zones.z1.name = 'Z1 Recovery';
    zones.z1.color = '#56d364';
    zones.z1.purpose = 'Active recovery, easy walk/swim';
    zones.z2.name = 'Z2 Aerobic Base';
    zones.z2.color = '#79c0ff';
    zones.z2.purpose = 'Fat oxidation, base fitness, Zone 2 training';
    zones.z3.name = 'Z3 Tempo';
    zones.z3.color = '#ffa657';
    zones.z3.purpose = 'Aerobic capacity building, moderate effort';
    zones.z4.name = 'Z4 Threshold';
    zones.z4.color = '#d29922';
    zones.z4.purpose = 'Lactate threshold, race pace';
    zones.z5.name = 'Z5 VO₂max';
    zones.z5.color = '#f85149';
    zones.z5.purpose = 'Peak VO₂max, high-intensity intervals';

    // ── Next-Day Readiness Score (0–100) ─────────────────────────
    // Component weights: HRV 30% | SpO2/hypoxia 25% | Sleep arch 20% | HR floor 15% | HR slope 10%
    var scores = {};

    // 1. RMSSD component (30 pts)
    // ∅ ABSENCE-SURVEY bf25e4f0f71c: no RMSSD is no score, not 0 of 30; dropped and renormalised like spo2.
    var rmssdScore = null;
    if (hrv.rmssd != null) {
      // 1Hz proxy thresholds (bpm): at HR≈53, 1bpm≈21ms. 50ms→2.3, 35ms→1.6, 25ms→1.2, 15ms→0.7
      if (hrv.rmssd >= 2.3) rmssdScore = 30;
      else if (hrv.rmssd >= 1.6) rmssdScore = 24;
      else if (hrv.rmssd >= 1.2) rmssdScore = 18;
      else if (hrv.rmssd >= 0.7) rmssdScore = 10;
      else rmssdScore = 4;
    }
    scores.rmssd = rmssdScore;

    // 2. SpO2 / hypoxic load component (25 pts)
    /* ∅ ABSENCE SCORED THE MAXIMUM. `odi4 ? odi4.rate : 0` and `hypDose ? … : 0` turned an
       UNANALYSED night into 0 and 0, which falls into the first branch and awards the full 25 — the
       best obtainable score on the hypoxic-load component, for a night whose hypoxic load was never
       measured. That inflates a READINESS total whose tiers carry a training recommendation
       ("Full training. Threshold, intervals, or VO₂max work appropriate."), so the fabrication did
       not stop at a number. `computeHypoxicDose` returns null below 60 rows, so this is a live path.
       An unmeasurable component is now NULL and is DROPPED from the total, with the remaining
       weights renormalised — the shape `mageR` and `autoRisk` already use. */
    var spo2Score = null;
    var odi4Rate = odi4 && odi4.rate != null ? odi4.rate : null;
    var hd94Rate = hypDose && hypDose.hd94PerHr != null ? hypDose.hd94PerHr : null;
    if (odi4Rate != null && hd94Rate != null) {
      if (odi4Rate < 2 && hd94Rate < 30) spo2Score = 25;
      else if (odi4Rate < 5 && hd94Rate < 60) spo2Score = 20;
      else if (odi4Rate < 10 && hd94Rate < 120) spo2Score = 13;
      else if (odi4Rate < 20) spo2Score = 7;
      else spo2Score = 2;
    }
    scores.spo2 = spo2Score;

    // 3. Sleep architecture (20 pts): duration + REM + deep estimates
    /* ∅ The sleep component is two halves, DURATION (10) and STAGE (10), and each scores only when measured.
       ABSENCE-SURVEY 51755be2e2ca: with no rows and no hint the duration was an assumed six hours (+7).
       ABSENCE-SURVEY f0210dc347e1: with no stage estimate a "neutral" +5 was added — a value inside the range a
       measured stage produces, so the score could not be read as "stage absent". The component's weight is
       the halves actually present (`scores.sleepMax`), so readiness renormalises over what was measured. */
    /* Residue 2026-09-29-oxydex-counts-rows-as-seconds, the duration half: `n / 60` is minutes only
       at exactly 1 Hz, and the box's ring runs 0.9854 rows/s, so the DURATION half of this component
       read ~1.5 % low on every box night — enough to drop a 7.05 h night under the 420-minute step.
       `_sampleDwell` reads the stamps and names its fallback. */
    var _kdw = n > 0 ? _sampleDwell(rows) : null;
    var durationMin = _kdw ? _kdw.coveredMs / 60000 : durationMinHint > 0 ? durationMinHint : null;
    var sleepScore = null,
      sleepMax = 0;
    if (durationMin != null) {
      sleepScore = durationMin >= 420 ? 10 : durationMin >= 360 ? 7 : durationMin >= 300 ? 4 : 1;
      sleepMax += 10;
    }
    if (stageProxy) {
      var stagePts = 0;
      if (stageProxy.remProxyMin >= 45) stagePts += 5;
      else if (stageProxy.remProxyMin >= 20) stagePts += 3;
      if (stageProxy.nremDeepMin >= 60) stagePts += 5;
      else if (stageProxy.nremDeepMin >= 30) stagePts += 3;
      sleepScore = (sleepScore || 0) + stagePts;
      sleepMax += 10;
    }
    scores.sleep = sleepScore;
    scores.sleepMax = sleepMax;

    // 4. HR floor (15 pts): lower nocturnal floor = better recovery
    var hrFloorScore = 0;
    if (hrRest <= 48) hrFloorScore = 15;
    else if (hrRest <= 54) hrFloorScore = 12;
    else if (hrRest <= 60) hrFloorScore = 8;
    else if (hrRest <= 68) hrFloorScore = 4;
    else hrFloorScore = 1;
    scores.hrFloor = hrFloorScore;

    // 5. HR slope / dipping (10 pts): negative slope = good nocturnal dip
    // ∅ ABSENCE-SURVEY c05e8f22a91b: no measured dip is no score — not a half-credit 5 between the measured bands.
    var hrSlopeScore = null;
    if (hrv.hrSlope != null) {
      if (hrv.hrSlope < -0.5) hrSlopeScore = 10;
      else if (hrv.hrSlope < 0) hrSlopeScore = 7;
      else if (hrv.hrSlope < 0.5) hrSlopeScore = 4;
      else hrSlopeScore = 1;
    }
    scores.hrSlope = hrSlopeScore;

    /* Sum only the components that were MEASURED, and rescale by the weight actually present.
       ⚠ Renormalising is itself an assumption — it treats the missing component as resembling the
       rest — so the basis is PUBLISHED rather than hidden: `readinessBasis` says which components
       scored and how many of the 100 points they covered, so a 78 over three components is
       distinguishable from a 78 over five. If nothing scored, readiness is null, not 0. */
    var _rdParts = [
      { k: 'rmssd', v: rmssdScore, w: 30 },
      { k: 'spo2', v: spo2Score, w: 25 },
      { k: 'sleep', v: sleepScore, w: sleepMax },
      { k: 'hrFloor', v: hrFloorScore, w: 15 },
      { k: 'hrSlope', v: hrSlopeScore, w: 10 }
    ];
    var _rdPresent = [];
    for (var _rp = 0; _rp < _rdParts.length; _rp++) {
      var _rv = _rdParts[_rp].v;
      if (_rv != null && isFinite(_rv)) _rdPresent.push({ k: _rdParts[_rp].k, v: +_rv, w: _rdParts[_rp].w });
    }
    var _rdWeight = _rdPresent.reduce(function (a, p) {
      return a + p.w;
    }, 0);
    var readinessBasis = {
      scored: _rdPresent.map(function (p) {
        return p.k;
      }),
      weightPresent: _rdWeight,
      weightTotal: 100
    };
    /* WHAT DRIVES THE TIER. The tier word reads as advice, and nothing beside it said that it comes
       from one night of an oximeter. This line names the parts that scored and the one that scored lowest. */
    var _rdName = { rmssd: 'HRV from pulse rate', spo2: 'SpO₂', sleep: 'sleep estimate', hrFloor: 'HR floor', hrSlope: 'HR slope' };
    var _rdLow = null;
    for (var _rl = 0; _rl < _rdPresent.length; _rl++) {
      var _rp1 = _rdPresent[_rl];
      if (_rp1.w > 0 && (_rdLow == null || _rp1.v / _rp1.w < _rdLow.v / _rdLow.w)) _rdLow = _rp1;
    }
    var readinessDriver =
      _rdLow == null
        ? null
        : 'Oximeter only · lowest part: ' +
          _rdName[_rdLow.k] +
          ' ' +
          _rdLow.v +
          ' of ' +
          _rdLow.w +
          ' · scored: ' +
          _rdPresent
            .map(function (p) {
              return _rdName[p.k];
            })
            .join(', ');
    var readiness =
      _rdWeight === 0
        ? null
        : Math.min(
            100,
            Math.max(
              0,
              Math.round(
                (_rdPresent.reduce(function (a, p) {
                  return a + p.v;
                }, 0) /
                  _rdWeight) *
                  100
              )
            )
          );

    // ── Readiness tier ─────────────────────────────────────────────
    var readinessTier, readinessColor, zoneRec, trainingNote;
    /* ∅ The tier must refuse alongside the score. Every comparison below is false against null, so
       an unscored night would have fallen through to "Rest Day" — advising rest on the strength of
       a measurement that does not exist, which is this fix's own defect pointing the other way. */
    if (readiness == null) {
      readinessTier = null;
      readinessColor = 'neutral';
      zoneRec = null;
      trainingNote = 'Not scored — no readiness component could be measured for this night.';
    } else if (readiness >= 85) {
      readinessTier = 'Optimal';
      readinessColor = 'good';
      zoneRec = 'z4_z5';
      trainingNote = 'Full training. Threshold, intervals, or VO₂max work appropriate.';
    } else if (readiness >= 70) {
      readinessTier = 'Good';
      readinessColor = 'good';
      zoneRec = 'z3_z4';
      trainingNote = 'Tempo or sub-threshold work. Avoid all-out efforts.';
    } else if (readiness >= 55) {
      readinessTier = 'Moderate';
      readinessColor = 'warn';
      zoneRec = 'z2_z3';
      trainingNote = 'Zone 2 aerobic base or moderate tempo. Skip HIIT.';
    } else if (readiness >= 40) {
      readinessTier = 'Low';
      readinessColor = 'warn';
      zoneRec = 'z1_z2';
      trainingNote = 'Recovery or easy Zone 2 only. Prioritize sleep tonight.';
    } else {
      // A state, like the four tiers above it. An oximeter night cannot prescribe a day of rest.
      readinessTier = 'Very low';
      readinessColor = 'bad';
      zoneRec = 'z1';
      trainingNote = 'Lowest band of this score. Easy recovery work only, and let how you feel decide.';
    }

    // ── Recommended zones for tomorrow ───────────────────────────
    var recZones = [];
    if (zoneRec === 'z4_z5') recZones = [zones.z3, zones.z4, zones.z5];
    else if (zoneRec === 'z3_z4') recZones = [zones.z2, zones.z3, zones.z4];
    else if (zoneRec === 'z2_z3') recZones = [zones.z2, zones.z3];
    else if (zoneRec === 'z1_z2') recZones = [zones.z1, zones.z2];
    else recZones = [zones.z1];

    // ── MAF training HR (Phil Maffetone): 180 − age ────────────────
    // Widely used aerobic base-building ceiling
    var mafHR = 180 - age;
    var mafAdj = '';
    /* ∅ `null >= 85` is false and `null < 55` is TRUE, so an unscored night would have taken a
       10 bpm recovery-deficit penalty off a readiness that does not exist. */
    if (readiness == null) {
      mafAdj = 'no adjustment (readiness not scored)';
    } else if (readiness >= 85) {
      mafAdj = '+5 (recovering well)';
      mafHR += 5;
    } else if (readiness < 55) {
      mafAdj = '-10 (recovery deficit)';
      mafHR -= 10;
    } else mafAdj = 'no adjustment';

    // ── LTHR estimate (Lactate Threshold HR) ─────────────────────
    // Conservative: HRmax × 0.88 (Seiler 2010 estimate for recreational athletes)
    var lthr = Math.round(hrMax * 0.88);
    var lthrNote = 'Zone 4 top ≈ LTHR. Confirm with field test (30-min max effort, avg last 20 min).';

    return oxyLimitKarv({
      hrRest: hrRest,
      hrMax: hrMax,
      hrr: hrr,
      zones: zones,
      allZones: [zones.z1, zones.z2, zones.z3, zones.z4, zones.z5],
      readiness: readiness,
      readinessBasis: readinessBasis,
      readinessDriver: readinessDriver,
      readinessTier: readinessTier,
      readinessColor: readinessColor,
      recZones: recZones,
      trainingNote: trainingNote,
      scores: scores,
      mafHR: mafHR,
      mafAdj: mafAdj,
      lthr: lthr,
      lthrNote: lthrNote,
      ageUsed: age,
      ageAssumed: ageAssumed,
      method: 'Karvonen HRR (ACSM 2022) · ' + (_hm.entered ? 'HRmax you entered' : 'Tanaka HRmax') + ' · MAF 180-formula' + (ageAssumed ? ' · age ' + age + ' ASSUMED (not entered)' : '')
    });
  }

  // ═══════════════════════════════════════════
  // v20 — LITERATURE-VALIDATED HYPOXIC METRICS
  // Source: Hui et al. 2024 (Respirology 29:825–834), Kulkas 2013
  // ═══════════════════════════════════════════

  // SBII (Sleep Breathing Impairment Index) — Hui 2024, best predictor CVD mortality
  // Formula: Σ(D_i² × T_i_min) / TRT_hr  [%²·min/hr] — each event contributes depth² × duration
  // nadir events computed inline from ODI-4 rolling baseline; result normalized per hour
  function computeSBII(rows, desat, durationHr, blArr, odiDrop) {
    var spo2 = rows.map(function (r) {
      return r.spo2;
    });
    var _WIN = 300;
    /* REFUSE (Clock Contract §2.6). `sbii` is `emerging` with goodDirection `down`, so 0 is the BEST
       value on the scale — and `Q1(low)` names the lowest-risk SHHS quintile explicitly. Returning
       those from insufficient data does not merely fabricate a number, it fabricates a CLINICAL
       STRATIFICATION: the reader sees a judgement already made, not a missing measurement. The cite
       is "best oximetry predictor of CVD mortality (Hui 2024, Respirology 29:825)". */
    // JAY-OXY-3 — the floor is 60 MEASURED seconds: a full-length night with no SpO2 read 0, Q1(low).
    if (_measuredN(rows, 'spo2') < 60 || durationHr <= 0) return { sbii: null, sbiiQ: null };
    // Nadir events from the ONE canonical primitive — DEX-EVENT-UNIFY-FOLLOWUPS §1 — scored on
    // the headline desats, not a private MEAN loop.
    //
    // DEEP-AUDIT-II §2.1: this re-ran `detectDesatEvents` itself and never read `desat.events`,
    // so it scored the UNGATED set. The oximeter self-gate (`selfGateDesat`) flags probe-squeeze
    // and finger-off artifacts, and `processNight` already subtracts them from the ODI-4 rate —
    // but SBII squares depth (D²·T), so an artifact "67 % cliff" that ODI-4 had explicitly
    // rejected re-entered here with quadratic weight: up to 6.5×, moving 3 of 11 nights a full
    // quintile. Take `desat.events` (the SURVIVING set) so the exclusion is inherited rather
    // than re-litigated. The `durationHr` denominator is deliberately untouched (ratified).
    // NOTE the two event shapes: the raw primitive emits `durationSec`, while
    // computeDesaturationProfile RE-SHAPES its events to `duration` (and drops `baseline`,
    // keeping `nadir`+`depth`). Read both, or the profile path silently yields NaN — which
    // JSON-serialises to null and, being NaN, fails every quintile comparison so the label
    // lands on 'Q5(high)'. A wrong-but-plausible worst-case grade, from a units mismatch.
    var _src = desat && Array.isArray(desat.events) ? desat.events : detectDesatEvents(spo2, { dropPct: _odiDropOf(odiDrop), exitPct: _odiDropOf(odiDrop), blArr: blArr });
    var nadirEvents = _src
      .map(function (e) {
        var dur = e.durationSec != null ? e.durationSec : e.duration;
        return { depth: e.depth, duration: dur, desatArea: (e.depth * dur) / 60 };
      })
      .filter(function (e) {
        return isFinite(e.depth) && isFinite(e.duration);
      });
    /* DELIBERATELY NOT A REFUSAL, and the distinction is the whole point of this change. This branch
       is reached only AFTER the guard above proved n >= 60 and durationHr > 0 — so the night was
       long enough and the detector simply found no desaturation events. That is a MEASUREMENT, and
       its honest answer is zero: a clean night genuinely sits in Q1(low). Nulling it here would
       fabricate ABSENCE where there is a real result, which is the mirror of the defect being fixed
       and destroys a true negative. Refuse when you could not look; report zero when you looked and
       found nothing. */
    if (!nadirEvents.length) return { sbii: 0, sbiiQ: 'Q1(low)' };
    var sum = 0;
    nadirEvents.forEach(function (e) {
      // Correct SBII: Σ(D_i² × T_i_min) / TRT_hr  [%²·min/hr] — Hui 2024
      sum += e.depth * e.depth * (e.duration / 60);
    });
    var sbii = durationHr > 0 ? +(sum / durationHr).toFixed(3) : 0;
    var q = sbii < 2.58 ? 'Q1(low)' : sbii < 6.49 ? 'Q2' : sbii < 12.8 ? 'Q3' : sbii < 25.54 ? 'Q4' : 'Q5(high)';
    return { sbii: sbii, sbiiQ: q };
  }

  // pRED_3p — Hui 2024, best predictor CVD morbidity
  // Formula: % of total recording time occupied by durations of events with ≥3% desaturation
  // Proxy from SpO2 only: cumulative duration of all ODI-3 dip events / total time × 100
  function computePRED3p(rows, dip3Events, blArr) {
    var n = rows.length;
    /* REFUSE (§2.6) — no rows at all is an absent measurement, not a clean night. `pred3p` is
       `emerging`, goodDirection `down`, so 0 is the best value on its scale, and `Q1` is the
       lowest-risk SHHS quintile. Contrast the nadir-events branch in computeSBII, which DOES
       report zero: there the night was long enough and the detector found nothing. */
    if (!n) return { pred3p: null, pred3pQ: null };
    // dip3Events: array of {start, end} indices from ODI-3 detection
    // We build this inline from rows
    var spo2 = rows.map(function (r) {
      return r.spo2;
    });
    // % of recording time occupied by ≥3% desaturations — DEX-EVENT-UNIFY-FOLLOWUPS §1.
    // Sourced from the ONE canonical primitive (ODI-3 threshold, simple re-rise close, no
    // min-length gate so every qualifying dip's time counts), not a private MEAN loop.
    // FINDING 1: artifact-gated (pulse from rows.hr) — an artifact desat's DURATION would
    // otherwise inflate pRED-3p exactly as its COUNT inflated the rest of the ODI-3 family.
    var pulseSeries = rows.map(function (r) {
      return r.hr;
    });
    /* API sweep F008 — the share counts measured seconds only. A night with none has no share, so
       it earns no quintile; a gappy night no longer divides by its unread rows. */
    var nMeasured = spo2.filter(function (v) {
      return v != null && isFinite(v);
    }).length;
    if (!nMeasured) return { pred3p: null, pred3pQ: null, pred3pReason: 'no measured SpO2 second' };
    var totalDuration = detectDesatEventsGated(spo2, { dropPct: 3, exitPct: 3, minSec: 0, blArr: blArr }, pulseSeries, _oxyFallSec(rows)).reduce(function (s, e) {
      return s + e.durationSec;
    }, 0);
    var pred3p = +((totalDuration / nMeasured) * 100).toFixed(2);
    // Quintile reference (SHHS): Q1<2.78%, Q2 2.78–6.19%, Q3 6.19–10.84%, Q4 10.84–19.04%, Q5>19.04%
    var q = pred3p < 2.78 ? 'Q1(low)' : pred3p < 6.19 ? 'Q2' : pred3p < 10.84 ? 'Q3' : pred3p < 19.04 ? 'Q4' : 'Q5(high)';
    return { pred3p: pred3p, pred3pQ: q };
  }

  // DesSev (Desaturation Severity) — Kulkas 2013 / Karhu (ABOSA)
  // Formula: Σ(desaturation_area) / total_time
  // Where desaturation_area = area between baseline (left peak) and SpO2 nadir per event
  // This is the proper "area under desaturation curve" without requiring manually scored events
  function computeDesSev(rows, blArr, desat, odiDrop) {
    var spo2 = rows.map(function (r) {
      return r.spo2;
    });
    var n = rows.length;
    /* REFUSE (§2.6). `desSev` is `emerging`, goodDirection `down` — 0 is the best value it can
       report, so under a minute of data it published the most reassuring possible answer. */
    if (n < 60) return { desSev: null, desSevReason: 'record-too-short', desSevCoveredSec: 0, desSevAbsentSec: 0 };
    // Desaturation area (Kulkas) — area = Σ per-second deficit vs each event's onset baseline,
    // scored over the CANONICAL ODI event set.
    //
    // DEEP-AUDIT-II §2.2: this previously ran the primitive at `dropPct:1, exitPct:1, minSec:0`.
    // A 1 % descent with NO minimum duration is not a desaturation — it is ordinary SpO₂ ripple,
    // so the integral swept most of the night and the index stopped discriminating: across the
    // 37-night O2Ring corpus it spanned 27.8–61.8 %-min/hr, the "good" band (<5) was unreachable
    // on EVERY night, and `ahiKulkas` — which takes desSev at weight 0.6 — ran a median 17× its
    // sibling `ahiODI4`, reporting "moderate apnea" (24) on nights ODI-4 scored normal (1.2).
    // A metric returning the same verdict for all 37 nights is measuring the noise floor.
    //
    // Now scored over `desat.events`: the same ≥4 % / ≥10 s ODI-4 set every other consumer uses,
    // already artifact-gated (§2.1), so the area is taken over events that are actually
    // desaturations. Falls back to deriving that canonical set when no profile is supplied so
    // direct callers keep working — the fallback is NOT artifact-gated, so the profile path is
    // preferred. Kulkas' area-under-the-curve concept is unchanged; only the event set is.
    var _evts = desat && Array.isArray(desat.events) ? desat.events : detectDesatEvents(spo2, { dropPct: _odiDropOf(odiDrop), exitPct: _odiDropOf(odiDrop), blArr: blArr });
    // Two event shapes (see computeSBII): the raw primitive carries `baseline`, while the
    // profile's re-shaped events drop it and keep `nadir`+`depth` — from which the onset
    // baseline is recoverable exactly. Without this the subtraction is NaN, every `d > 0`
    // is false, and the index reports a silent, confident 0.
    /* §∅: `base - null` is `base`, which is > 0, so every ABSENT second inside an event added the
       full baseline to the area. Probe: one event over 10 absent seconds returned desSev 980,
       against 0 for the same ten seconds measured. An absent second contributes no area, and the
       seconds that did contribute are reported beside the value. */
    var totalArea = 0,
      coveredSec = 0,
      absentSec = 0;
    _evts.forEach(function (e) {
      var base = e.baseline != null ? e.baseline : e.nadir != null && e.depth != null ? e.nadir + e.depth : null;
      if (base == null || !isFinite(base)) return;
      for (var k = e.startIdx; k < e.endIdx; k++) {
        var sv = spo2[k];
        if (sv == null || !isFinite(sv)) {
          absentSec++;
          continue;
        }
        coveredSec++;
        var d = base - sv;
        if (d > 0) totalArea += d;
      }
    });
    // Normalize: area in %-seconds → %-min/hr
    /* ∅ Shrike 1709 A1 and A2 — the index divides by the MEASURED SpO2 seconds, as its sibling
       `computePRED3p` does. All rows let a dropout dilute the severity toward the best value. A
       night with no measured second has no events to score, so it refuses and names that. */
    var nMeasured = spo2.filter(function (v) {
      return v != null && isFinite(v);
    }).length;
    var durationHr = nMeasured / 3600;
    /* §∅: the `: 0` arm published a severity of zero for a record with no duration to divide by —
       the reassuring answer for a question never asked. Both refusals now NAME themselves, and an
       event set whose every second is absent refuses rather than reporting the 0 it measured over
       nothing. No events at all is a real zero, and keeps its number. */
    var desSev = null,
      desSevReason = null;
    if (!nMeasured) desSevReason = 'no-measured-spo2-second';
    else if (!(durationHr > 0)) desSevReason = 'no-duration';
    else if (_evts.length && coveredSec === 0) desSevReason = 'event-seconds-absent';
    else desSev = +(totalArea / 60 / durationHr).toFixed(2);
    return { desSev: desSev, desSevReason: desSevReason, desSevCoveredSec: coveredSec, desSevAbsentSec: absentSec };
  }

  // CT90 / CT89 / CT88 per-second (precise, already in tIdx but now surfaced as distinct fields)
  /* ── dwell, not row counts ──────────────────────────────────────────────────────────────────
     Residue 2026-09-29-oxydex-counts-rows-as-seconds: `computeCTprecise` counted ROWS below each
     threshold and published them as `ct90s` … `ct80s`, and the sleep-duration component counted rows
     as minutes. Both are true only if the device samples at exactly 1 Hz. The box's ring does not:
     measured on vigil's 2026-09-28 night (`Wellue_O2Ring-S_S8AW2100_20260928213651_SPO2.csv`) 23 826
     rows span 24 179 s, which is 0.9854 rows/s, with 538 two-second steps, one 3 s, one 4 s and 189
     doubled (zero-second) stamps. So CT read ~1.5 % LOW on every box night and anything per hour of a
     row-derived duration read ~1.5 % HIGH. A fixed cadence would fix new nights only; captured nights
     stay as recorded, so the time has to come from the stamps the rows already carry.
     This is the accident DEEP-AUDIT-II §2.3 fixed for `gapPct` — seconds divided by a sample count —
     and it takes the same remedy: derive the time from the stamps and NAME the fallback when there
     are none (`source`, the sibling of `gapSpanSource: 'assumed-1Hz'`).
     Each row holds its value until the next stamp, so a doubled stamp holds it for 0 s. A step longer
     than `_DWELL_CAP_MULT` cadences is a DISCONTINUITY and not dwell: the excess becomes
     `uncoveredMs` rather than attributing a gap's whole length to the one sample before it, which is
     §∅'s reduced-coverage half — the covered time is annotated, the metric is not refused. The last
     row has no next stamp and holds its value for one cadence. */
  var _DWELL_CAP_MULT = 2;
  function _rowTMs(r) {
    if (!r) return NaN;
    if (r.tMs != null && isFinite(r.tMs)) return r.tMs;
    return r.t != null ? +r.t : NaN;
  }
  function _sampleDwell(rows) {
    var n = rows ? rows.length : 0,
      dwell = new Array(n),
      i,
      dt;
    if (!n) return { dwellMs: dwell, cadenceMs: null, coveredMs: 0, uncoveredMs: 0, source: 'empty' };
    var steps = [];
    for (i = 1; i < n; i++) {
      dt = _rowTMs(rows[i]) - _rowTMs(rows[i - 1]);
      if (isFinite(dt) && dt > 0) steps.push(dt);
    }
    if (!steps.length) {
      /* ∅ — no usable stamps, so the seconds are SYNTHESISED under the ring's documented 1 Hz and the
         caller publishes `source` so a reader can tell that from a stamped night. */
      for (i = 0; i < n; i++) dwell[i] = 1000;
      return { dwellMs: dwell, cadenceMs: 1000, coveredMs: n * 1000, uncoveredMs: 0, source: 'assumed-1Hz' };
    }
    steps.sort(function (a, b) {
      return a - b;
    });
    var cad = steps[steps.length >> 1],
      cap = _DWELL_CAP_MULT * cad,
      covered = 0,
      uncovered = 0,
      d;
    for (i = 0; i < n; i++) {
      dt = i + 1 < n ? _rowTMs(rows[i + 1]) - _rowTMs(rows[i]) : cad;
      // A backward or absent stamp holds nothing: it is a clock failure, not a dwell of its own.
      if (!isFinite(dt) || dt < 0) dt = 0;
      d = dt < cap ? dt : cap;
      dwell[i] = d;
      covered += d;
      uncovered += dt - d;
    }
    return { dwellMs: dwell, cadenceMs: cad, coveredMs: covered, uncoveredMs: uncovered, source: 'stamps' };
  }

  /* B7 — how much of the time T90 and CT90 count (SpO2 below 90) and the nadir fall on a MOVING sample.
     Both T90 and CT90 read the same below-90 population, so one pair of counts annotates both. A row
     with no motion reading is counted apart (`below90MotionAbsentN`) and never read as stillness; the
     share divides by the rows that carry a motion reading. A night whose whole motion column is absent
     or stuck publishes null and names the reason. Annotation only: no metric changes. */
  function computeMotionOverlap(rows, nadir, unusableReason) {
    if (unusableReason) {
      return { reason: unusableReason, below90N: null, below90MovingN: null, below90MotionAbsentN: null, below90MovingPct: null, nadirMoving: null };
    }
    var below = 0,
      moving = 0,
      absent = 0,
      nadirRows = 0,
      nadirMoving = 0;
    for (var i = 0; rows && i < rows.length; i++) {
      var v = rows[i].spo2;
      if (v == null || !isFinite(v)) continue;
      var m = rows[i].motion;
      var has = m != null && isFinite(m);
      if (v < 90) {
        below++;
        if (!has) absent++;
        else if (m > 0) moving++;
      }
      if (nadir != null && v === nadir && has) {
        nadirRows++;
        if (m > 0) nadirMoving++;
      }
    }
    var measured = below - absent;
    return {
      reason: null,
      below90N: below,
      below90MovingN: moving,
      below90MotionAbsentN: absent,
      below90MovingPct: measured > 0 ? +((100 * moving) / measured).toFixed(1) : null,
      nadirMoving: nadirRows > 0 ? nadirMoving > 0 : null
    };
  }

  function computeCTprecise(rows) {
    var n = rows ? rows.length : 0;
    // The seconds come from the stamps (see `_sampleDwell` above), never from the row count.
    var dw = _sampleDwell(rows);
    var ms90 = 0,
      ms89 = 0,
      ms88 = 0,
      ms85 = 0,
      ms80 = 0;
    var c90 = 0,
      c89 = 0,
      c88 = 0,
      c85 = 0,
      c80 = 0;
    var ctAbsentMs = 0;
    for (var i = 0; i < n; i++) {
      var v = rows[i].spo2;
      /* B4 (Tern batch 56) — the dwell of a row with no reading is time nobody measured. It leaves the
         covered span and is named as absent beside the cap's own uncovered time. */
      if (v == null || !isFinite(v)) {
        const dm = dw.dwellMs[i];
        if (Number.isFinite(dm) && dm > 0) ctAbsentMs += dm;
      }
      /* 🔴 §∅ — `null < 90` IS TRUE IN JS, so an absent second counted as time below EVERY threshold.
         Latent until 2026-10-11: `parseCSV` deleted the device's `'- -'` rows, so no null ever reached
         this loop. #3408 carries them, which made the defect live — measured on the extracted function,
         150 rows of which 100 were a healthy 97 % and 50 absent reported ct90s/ct89s/**ct80s all 50**:
         a night with no desaturation publishing fifty seconds below 80 %.
         The guard is the presence test, not falsiness — a real 0 is impossible here (SpO₂ is range-
         checked to 50–100 at parse) but the same shape elsewhere must not blank a measured zero, and
         the siblings in this file already carry it: `computeHypoxicBurden` does `if (v == null)
         continue` and the t88/t85 block filters `r.spo2 != null` under a comment saying "without the
         null guard a dropout reads as time in severe hypoxemia". This loop and `computeCT94` were the
         two the file had missed. */
      if (v == null || !isFinite(v)) continue;
      var d = dw.dwellMs[i];
      if (v < 90) {
        ms90 += d;
        c90++;
      }
      if (v < 89) {
        ms89 += d;
        c89++;
      }
      if (v < 88) {
        ms88 += d;
        c88++;
      }
      if (v < 85) {
        ms85 += d;
        c85++;
      }
      if (v < 80) {
        ms80 += d;
        c80++;
      }
    }
    var _sec = function (ms) {
      return +(ms / 1000).toFixed(0);
    };
    // JAY-OXY-3 — with no measured SpO2 the time below a threshold is unknown, and 0 s is a finding.
    var _seen = _measuredN(rows, 'spo2') > 0;
    var _below = function (ms) {
      return _seen ? _sec(ms) : null;
    };
    var _belowMin = function (ms) {
      return _seen ? +(ms / 60000).toFixed(1) : null;
    };
    return {
      ct90s: _below(ms90),
      ct89s: _below(ms89),
      ct88s: _below(ms88),
      ct85s: _below(ms85),
      ct80s: _below(ms80),
      ct90m: _belowMin(ms90),
      ct89m: _belowMin(ms89),
      ct88m: _belowMin(ms88),
      ct85m: _belowMin(ms85),
      /* The basis travels with the numbers, flat and scalar like every other key in this file — the
         full-metrics table walks these blocks leaf by leaf, and a nested object would reach the reader
         as a JSON blob. `ctSource` is the sibling of `dataGaps.gapSpanSource`: it names a synthesised
         cadence so a reader can tell that from a stamped night. The `…n` keys are the ROW counts the
         thresholds hit, which is what makes the cadence visible (609 s over 600 samples), and
         `ctUncoveredSec` is the time the cap excluded — gaps, which belong to no sample. */
      ct90n: _seen ? c90 : null,
      ct89n: _seen ? c89 : null,
      ct88n: _seen ? c88 : null,
      ct85n: _seen ? c85 : null,
      ct80n: _seen ? c80 : null,
      ctSource: dw.source,
      ctCadenceMs: rows.heldStepMs || rows.thinnedStepMs || dw.cadenceMs, // the cadence of the FILE, never of the 1 s grid
      ctCoveredSec: _sec(dw.coveredMs - ctAbsentMs),
      ctUncoveredSec: _sec(dw.uncoveredMs + ctAbsentMs),
      ctAbsentSec: _sec(ctAbsentMs)
    };
  }

  // ═══════════════════════════════════════════
  // JSONL IMPORT — load pre-processed night summaries
  // ═══════════════════════════════════════════
  /* The night key is a calendar day `YYYY-MM-DD` from the clock, or the word this node writes when no row held a
     stamp. No other text is a date, so the loader refuses it and never prints it. */
  function oxyNightDateOk(d) {
    if (d === 'Unknown') return true;
    var m = typeof d === 'string' && /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
    if (!m) return false;
    // `Date.UTC` moves 31 February to March, so the date must read back as it was written
    return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toISOString().slice(0, 10) === d;
  }
  /* A label of the hypoxic load had no cited band, so the calculation gives none. A file from before
     that change still holds one, and it does not come back through the loader. */
  function _hypLoadNoLabel(h) {
    return h && h.hlLabel != null ? Object.assign({}, h, { hlLabel: null, hlLabelReason: 'no-cited-band' }) : h;
  }
  /* WHAT THE FILE SAYS ABOUT THE NIGHT, beside its numbers. The writer gives each of these keys
     (`oxyBuildNightElement`), and the loader kept none, so a saved review said that nobody had looked
     for a clock step or counted a dropped row. The three `file…` keys are answers of the build that made
     the file. No build of today can make them again without the rows, so they travel as they stand. */
  function _oxyNightFacts(obj) {
    var out = /** @type {Record<string, any>} */ ({
      clockSeamScan: obj.clockSeamScan || null,
      rowsDropped: obj.rowsDropped || null,
      contentId: obj.contentId != null ? obj.contentId : null
    });
    ['coverage', 'sessionSplit', 'startSource', 'clockSeams', 'clockSeamRefusals'].forEach(function (k) {
      if (obj[k]) out[k] = obj[k];
    });
    if (obj.measurement) out.fileMeasurement = obj.measurement;
    if (obj.ecgFusion) out.fileEcgFusion = obj.ecgFusion;
    if (obj.signalQuality !== undefined) {
      out.fileSignalQuality = { signalQuality: obj.signalQuality };
      if (obj.signalQualityReason) out.fileSignalQuality.signalQualityReason = obj.signalQualityReason;
    }
    return out;
  }
  function parseJSONL(text) {
    var results = [];
    // Accept a top-level JSON array (the unified _summary.json export) by
    // flattening it to one-object-per-line, then reuse the JSONL line loop.
    var _t = text.trim();
    if (_t.charAt(0) === '[') {
      try {
        var _arr = JSON.parse(_t);
        if (Array.isArray(_arr))
          text = _arr
            .map(function (o) {
              return JSON.stringify(o);
            })
            .join('\n');
      } catch (_e) {
        /* fall through to line-by-line */
      }
    }
    var lines = text.trim().split(/\r?\n/);
    /* ∅ Shrike 2628 F2 — each line that did not load is counted by its reason, so a file that
       loads one night does not lose its other lines in silence. The count rides on the array as
       `unloaded`, which no array method or JSON copy carries on. */
    var unloaded = { lines: 0, malformed: 0, noNight: 0, badDate: 0, failed: 0 };
    Object.defineProperty(results, 'unloaded', { value: unloaded, enumerable: false });
    lines.forEach(function (line) {
      line = line.trim();
      if (!line) return;
      unloaded.lines++;
      var parsed = false;
      try {
        var obj = JSON.parse(line);
        parsed = true;
        // Must have date + stats to be valid
        if (!obj || !obj.date || !obj.stats) {
          unloaded.noNight++;
          return;
        }
        if (!oxyNightDateOk(obj.date)) {
          unloaded.badDate++;
          return;
        }
        var s = obj.stats;
        var R = obj.research && typeof obj.research === 'object' ? obj.research : {};
        // Reconstruct night object compatible with renderAll/nightRowInner/nightDetail
        var night = {
          date: obj.date,
          t0Ms: obj.t0Ms != null ? obj.t0Ms : s.startTs != null ? s.startTs : null,
          offsetMin: obj.offsetMin != null ? obj.offsetMin : null,
          fname: obj.file || obj.date,
          /* Each count that the file holds stays, and the list below states only the fields that need a
             `null` when the file does not hold them. A list of names alone lost each later field:
             `recordedMin`, so a night with a hole read its span as its recorded time, and the reason
             and count fields beside the minimum. */
          stats: Object.assign({}, s, {
            /* §∅ — `|| 0` made a night whose duration was NEVER RECORDED identical to a zero-duration
               night, and a mean SpO2 of 0 is not merely wrong but impossible, so it cannot even be
               caught downstream by a plausibility guard. Same reasoning and same shape as `meanPi` and
               `motionPct` below, which already do this. Note `!= null` and not `||`: a genuine 0 must
               survive, and that is exactly the value `||` cannot distinguish from absence.
               Consumers already guard on falsiness (`(n.stats && n.stats.durationMin) || 0`,
               `if (s0.durationMin)`, `s.durationMin ? … : ''`), so what changes is the RECORD, not the
               render — it stops asserting a measurement nobody made. */
            durationMin: s.durationMin != null ? s.durationMin : null,
            start: s.start || '',
            end: s.end || '',
            startTs: s.startTs != null ? s.startTs : null,
            meanSpo2: s.meanSpo2 != null ? s.meanSpo2 : null,
            /* §∅ — the remaining eight. `maxSpo2 || 100` was the worst of the set: 100 is in-range
               AND FLATTERING, so unlike a 0 it cannot be caught by a downstream plausibility guard —
               a night nobody measured reported a perfect one. Same `!= null` form as `meanPi`,
               `motionPct`, `durationMin` and `meanSpo2` above, and for the same reason: a genuine 0
               must survive, and 0 is exactly the value `||` cannot tell from absence.
               ⚠️ The render was fixed in the SAME change, not left to follow. Passing null to the old
               consumers was silently wrong in BOTH directions — `null >= 90` is false so Min SpO₂ read
               "bad", while `null < 5` is true so T95, T90, Mean HR and Max HR all read "good". Shipping
               the producer half alone would have turned an unmeasured night into a healthy-looking
               one, which is worse than the zero it replaced. */
            minSpo2: s.minSpo2 != null ? s.minSpo2 : null,
            maxSpo2: s.maxSpo2 != null ? s.maxSpo2 : null,
            spo2Std: s.spo2Std != null ? s.spo2Std : null,
            t95pct: s.t95pct != null ? s.t95pct : null,
            t90pct: s.t90pct != null ? s.t90pct : null,
            meanHr: s.meanHr != null ? s.meanHr : null,
            minHr: s.minHr != null ? s.minHr : null,
            maxHr: s.maxHr != null ? s.maxHr : null,
            // §4 Phase 1: perfusion index — null (NOT 0) when the input carried no PI, so a consumer
            // reading the export can tell "no PI sensor data" from "zero perfusion".
            meanPi: s.meanPi != null ? s.meanPi : null,
            piFrames: s.piFrames || 0,
            // §3 — same reasoning as meanPi directly above: `|| 0` would turn a faulted motion
            // column into a report of a perfectly still night, which is the opposite of the truth.
            motionPct: s.motionPct != null ? s.motionPct : null,
            // ∅ ABSENCE-SURVEY 0e9b40d1425a: the three `|| 0` holdouts of this block. An export without
            // them did not count zero rows or zero artifacts; it did not say.
            n: s.n != null ? s.n : null,
            /* Tern batch 56 B5 (OX-3): the MEASURED count that `processNight` publishes beside the
               row count `n`. Every rate in the stats block divides by it, so the T-index fallback
               below needs it, and an import that dropped it rebuilt T95 and T90 seconds over the
               rows, absences included. Null when the export carried none, never `n`. */
            nSpo2: s.nSpo2 != null && isFinite(s.nSpo2) ? s.nSpo2 : null,
            // OX-7 S2: the count that the page prints beside T90; a stored night without one has none
            spo2MeasuredSec: s.spo2MeasuredSec != null ? s.spo2MeasuredSec : null,
            artifactHrCleaned: s.artifactHrCleaned != null ? s.artifactHrCleaned : null,
            artifactSpikesRemoved: s.artifactSpikesRemoved != null ? s.artifactSpikesRemoved : null
          }),
          /* §∅ — `|| { rate: 0, count: 0 }` DEFEATED guards that were already correct. Every
             consumer tests the block for presence (`if (n.odi4)` at oxydex-render.js and
             oxydex-fusion.js, `n.odi4 ? n.odi4.rate : ''` in the CSV, `: null` in oxydex-cross.js),
             so a synthesised block made all of them true and a night that carries NO ODI-4 at all
             rendered "ODI-4 Rate 0/hr" graded **good** — in-band, flattering, and indistinguishable
             from a genuinely excellent night. Restoring null does not need a consumer change; it
             gives the existing guards back the absence they were written for. */
          odi4: obj.odi4 || null,
          odi3: obj.odi3 || null,
          hrv: obj.hrv
            ? Object.assign({}, obj.hrv, {
                /* DEEP-AUDIT-IV §3-RESULT — `|| 0` turned an absent proxy into a measured 0.00 in the
                   export a consumer reads. The two proxies are still tried in order; what changes is
                   that "neither was measured" now leaves null instead of a number nobody computed. */
                hrSdnn: obj.hrv.hrSdnnProxy != null && isFinite(obj.hrv.hrSdnnProxy) ? obj.hrv.hrSdnnProxy : obj.hrv.hrSdnn != null && isFinite(obj.hrv.hrSdnn) ? obj.hrv.hrSdnn : null,
                /* §∅ — the six siblings of `hrSdnn` directly above, which DEEP-AUDIT-IV §3-RESULT
                   already fixed for exactly this reason; this finishes the pass it began. `|| 0`
                   turned an absent proxy into a measured 0.00, and `hrFloor` was the costly one:
                   oxydex-fusion.js:863 guards `if (hrv.hrFloor != null)` and then grades it against
                   55/62, so an unmeasured floor of 0 rendered as a GOOD resting floor. `!= null`,
                   never `||` — a genuine 0 must survive, and 0 is precisely the value `||` cannot
                   tell from absence. */
                pnn3: obj.hrv.pnn3 != null ? obj.hrv.pnn3 : null,
                hrFloor: obj.hrv.hrFloor != null ? obj.hrv.hrFloor : null,
                hrSlope: obj.hrv.hrSlope != null ? obj.hrv.hrSlope : null,
                rsaProxy: obj.hrv.rsaProxy != null ? obj.hrv.rsaProxy : null,
                rmssd: obj.hrv.rmssd != null ? obj.hrv.rmssd : null,
                sdsd: obj.hrv.sdsd != null ? obj.hrv.sdsd : null,
                sdsdReason: obj.hrv.sdsdReason || null,
                maxHr: obj.hrv.maxHr != null ? obj.hrv.maxHr : null,
                n: obj.hrv.n != null ? obj.hrv.n : null
              })
            : null,
          spikes: (function () {
            var evArr = obj.hr_spikes && Array.isArray(obj.hr_spikes.events) ? obj.hr_spikes.events : Array.isArray(obj.hr_spikes) ? obj.hr_spikes : [];
            if (evArr.length) {
              return evArr.map(function (sp) {
                // ∅ ABSENCE-SURVEY 773f10412ae2: `|| 0` made a detail-less spike a 0 bpm baseline/peak spike,
                // which the consumers' own `sp.baseline == null || sp.peak == null` guards could no longer
                // skip. And `parseTimeStr` answers 0 for a string it cannot parse, so an unparseable time
                // became minute 0; it is asked only of a string that carries an HH:MM:SS.
                var _t = sp.time && /\d{2}:\d{2}:\d{2}/.test(sp.time) ? parseTimeStr(sp.time) : null;
                return {
                  time: sp.time || '',
                  baseline: sp.baseline != null ? sp.baseline : null,
                  peak: sp.peak != null ? sp.peak : null,
                  duration: sp.duration != null ? sp.duration : null,
                  spo2: sp.spo2 != null ? sp.spo2 : null,
                  mfm: sp.mfm != null ? sp.mfm : _t != null ? _t / 60 : null
                };
              });
            }
            // No event detail — preserve count for summary-mode nights
            /* ∅ MSX-25 (Shrike 2486 A4) — an empty list says that the detector ran and found no spike. A
               record with no `hr_spikes` block, or with a null count, carries no such evidence. */
            var hsp = obj.hr_spikes;
            if (hsp == null) return null;
            if (Array.isArray(hsp)) return [];
            if (hsp.count > 0) return { length: hsp.count };
            if (hsp.count === 0) return [];
            return hsp.count === undefined && Array.isArray(hsp.events) ? [] : null;
          })(),
          // osc: import the full oscillations object (peakCrossings / first / last included)
          // ∅ ABSENCE-SURVEY e012278db97c: no `oscillations` block is no evidence the detector ran — null, as its
          // siblings below use, never a zero-filled "clean night, 0 episodes". Every reader tests `n.osc`.
          osc: obj.oscillations || null,
          period: obj.hr_spikes && obj.hr_spikes.periodicity && obj.hr_spikes.periodicity.pattern ? obj.hr_spikes.periodicity : null,
          tIdx: (function () {
            /* ── READ WHAT WAS EXPORTED. The exporter already publishes the honest answer ───────────
               `computeTIndex` counts the SAMPLES below each threshold, and at the ring's 1 Hz a sample
               count IS seconds — `research.tIdx[95].secs`. This path discarded it and recomputed from
               two quantities on DIFFERENT BASES: `t95pct` is a fraction of SAMPLES, `durationMin` is
               WALL clock. Their product attributes every dropped second to time-below-95, because the
               samples that were never recorded are not in the numerator but their wall time is in the
               multiplier. On a night with 20 % dropout that is a +25 % overstatement of T95 seconds.
               The right number was in the file the whole time; the wrong one was derived from it. */
            var ex = obj.research && obj.research.tIdx;
            if (ex && typeof ex === 'object') {
              var out = {};
              for (var k in ex) {
                if (!Object.prototype.hasOwnProperty.call(ex, k)) continue;
                var e = ex[k];
                if (e && (e.secs != null || e.pct != null)) out[k] = Object.assign({}, e, { pct: e.pct != null ? e.pct : null, secs: e.secs != null ? e.secs : null });
              }
              if (Object.keys(out).length) return out;
            }
            /* FALLBACK — a SUMMARY-MODE export that carries no `research` block at all. Seed from the
               percentages, and use the RECORDED seconds when the export states them rather than the
               wall span; `durationMin` is the last resort and is the base that made this wrong.
               ⚠️ `tIdxBasis` says which one was used, so a consumer is never left inferring it from a
               number that looks the same either way. */
            var idx = {};
            var measSec = s.nSpo2 != null && isFinite(s.nSpo2) ? s.nSpo2 : null; // rows with a measured SpO2, 1 Hz
            var recSec = s.n != null && isFinite(s.n) ? s.n : null; // rows actually recorded, 1 Hz
            // ∅ ABSENCE-SURVEY 483e784c9219: with neither `n` nor `durationMin` there is NO basis — `|| 0` gave
            // `secs: 0` beside a real pct and labelled it a wall duration that does not exist.
            // B5 (OX-3): the percentages divide by the measured count, so that count is the first basis.
            var basis = measSec != null ? measSec : recSec != null ? recSec : s.durationMin != null && isFinite(s.durationMin) ? s.durationMin * 60 : null;
            if (s.t95pct != null) idx[95] = { pct: s.t95pct, secs: basis != null ? Math.round((s.t95pct / 100) * basis) : null };
            if (s.t90pct != null) idx[90] = { pct: s.t90pct, secs: basis != null ? Math.round((s.t90pct / 100) * basis) : null };
            if (Object.keys(idx).length) idx.tIdxBasis = measSec != null ? 'measured-samples' : recSec != null ? 'recorded-samples' : basis != null ? 'wall-duration' : null;
            return idx;
          })(),
          // ── v18–v20 fields: restore from the export's descriptive key names ──
          // (the exporter renames internal fields; reading the short names gives
          //  undefined, which the old code silently treated as null — data lost)
          hb: obj.hypoxicBurden || null,
          motion: obj.motionProfile || null,
          stab: obj.sleepStability || null,
          motSleep: obj.sleepQuality || null,
          desat: obj.desatProfile || null,
          hrProf: obj.hrProfile || null,
          cross: obj.crossSignal || null,
          spo2Adv: obj.spo2Advanced || null,
          hrAdv: obj.hrAdvanced || null,
          comp: obj.composite || null,
          sbii: obj.sbii || null,
          pred3p: obj.pred3p || null,
          desSev: obj.desSev || null,
          ctPrec: obj.ctPrecise || null,
          flags: (obj.flags || []).map(function (f) {
            if (typeof f !== 'string') return f;
            return { code: f, sev: _flagSev(f) };
          }),
          // ── newMetrics: the v20.6+ extended metrics packed under one sub-key ──
          spo2Drift: (obj.newMetrics || {}).spo2Drift || null,
          odi2: (obj.newMetrics || {}).odi2 || null,
          odiMeanBl: (obj.newMetrics || {}).odiMeanBaseline || null,
          spo2Over: (obj.newMetrics || {}).spo2Overshoot || null,
          spo2Ac1: (obj.newMetrics || {}).spo2Ac1 || null,
          hrFreq: (obj.newMetrics || {}).hrFreqBands || null,
          /* RETRACTED, and a retracted metric must not come back through the loader. `respRate` has
             been `null` at compute since #2527 (r = 0.05 against two inductance belts — the proxy does
             not measure respiration), but exports written BEFORE that still carry a number, and reading
             it back here re-surfaced the "Respiratory Rate (RSA spectral proxy)" section on reload — an
             unattributed proxy reaching a reader by the one path the retraction did not cover
             (residue 2026-09-03-oxydex-proxy-resprate-unattributed / -has-no-consumer). The reload
             carries the same named null as compute, whatever the export held. */
          respRate: respRateRetracted(),
          hrAsym: (obj.newMetrics || {}).hrAsymmetry || null,
          hrQuart: (obj.newMetrics || {}).hrQuartiles || null,
          spo2HRLag: (obj.newMetrics || {}).spo2HRLag || null,
          spkDecay: (obj.newMetrics || {}).spikeDecay || null,
          spkUnder: (obj.newMetrics || {}).spikeUndershoot || null,
          spkRise: (obj.newMetrics || {}).spikeRiseRate || null,
          dataGaps: (obj.newMetrics || {}).dataGaps || null,
          hrFlat: (obj.newMetrics || {}).hrFlatlines || null,
          spo2Ceil: (obj.newMetrics || {}).spo2Ceiling || null,
          odri: (obj.newMetrics || {}).odri || null,
          spo2Pct: (obj.newMetrics || {}).spo2Pct || null,
          spo2PctReason: (obj.newMetrics || {}).spo2PctReason || null,
          spo2Shape: (obj.newMetrics || {}).spo2Shape || null,
          hrCV: (obj.newMetrics || {}).hrCV || null,
          hypDose: (obj.newMetrics || {}).hypDose || null,
          t88t85: (obj.newMetrics || {}).t88t85 || null,
          lcsp: (obj.newMetrics || {}).lcsp || null,
          poincare: (obj.newMetrics || {}).poincare || null,
          o2hrEff: (obj.newMetrics || {}).o2hrEff || null,
          condSpo2: (obj.newMetrics || {}).condSpo2 || null,
          nadirTrend: (obj.newMetrics || {}).nadirTrend || null,
          iei: (obj.newMetrics || {}).iei || null,
          recovCV: (obj.newMetrics || {}).recovCV || null,
          hrNadirT: (obj.newMetrics || {}).hrNadirT || null,
          spo2NadirT: (obj.newMetrics || {}).spo2NadirT || null,
          rmssdArc: (obj.newMetrics || {}).rmssdArc || null,
          spk50Rec: (obj.newMetrics || {}).spk50Rec || null,
          stageProxy: (obj.newMetrics || {}).stageProxy || null,
          sleepWake: (obj.newMetrics || {}).sleepWake || null,
          ...(obj.absentReasons && typeof obj.absentReasons === 'object' ? { absentReasons: obj.absentReasons } : {}),
          ...((obj.newMetrics || {}).sleepWakeReason ? { sleepWakeReason: obj.newMetrics.sleepWakeReason } : {}),
          vo2est: (function () {
            var v = (obj.newMetrics || {}).vo2est || null;
            if (!v) return null;
            // Recalculate vo2est in case stored value pre-dates rmssdAdj being applied
            // (older exports stored vo2est = 15.3×HRmax/HRrest without the adjustment)
            if (v.hrRest && v.hrMax && v.rmssdAdj != null) {
              var base = +(15.3 * (v.hrMax / v.hrRest)).toFixed(1);
              var corrected = +(base + (v.dfaAdj || 0) + v.rmssdAdj).toFixed(1);
              if (corrected !== v.vo2est) v = Object.assign({}, v, { vo2est: corrected });
            }
            return oxyLimitVo2(v); // the profile of today also limits a night from an older export
          })(),
          bpProj: (obj.newMetrics || {}).bpProj || null,
          karv: oxyLimitKarv((obj.newMetrics || {}).karv || null),
          ...(obj.profileLimit && Array.isArray(obj.profileLimit.refused) ? { profileLimit: obj.profileLimit } : {}),
          /* The research blocks. This list was `null` for each name, with the words "not yet exported",
             after the writer had begun to export them all in `research`. A block that the file does not
             hold is still `null`. */
          ct94: R.ct94 || null,
          extras: R.extras || null,
          rolling: R.rolling || null,
          patScore: R.patScore || null,
          dfa: R.dfa || null,
          fft: R.fft || null,
          hrEnt: R.hrEnt || null,
          ssi: R.ssi || null,
          circHR: R.circHR || null,
          spo2Ent: R.spo2Ent || null,
          hypLoad: _hypLoadNoLabel(R.hypLoad || null),
          recIdx: R.recIdx || null,
          breathI: R.breathI || null,
          oxyCrash: R.oxyCrash || null,
          hrnDip: R.hrnDip || null,
          desatAsym: R.desatAsym || null,
          slopes: R.slopes || null,
          pbMet: R.pbMet || null,
          sleepArch: R.sleepArch || null,
          odi1: R.odi1 || null,
          summary: null,
          ..._oxyNightFacts(obj),
          // Recompute MOS + AHI estimates from available scalars — no raw rows needed
          mos: (function () {
            try {
              // ∅ an imported summary that carries no ODI-4 or CT90 is not a night without them
              var o4r = obj.odi4 && obj.odi4.rate != null ? obj.odi4.rate : null;
              var ct90s = obj.ctPrecise && obj.ctPrecise.ct90s != null ? obj.ctPrecise.ct90s : null;
              return computeMOS(o4r, ct90s);
            } catch (_e) {
              return null;
            }
          })(),
          ahiEst: (function () {
            try {
              var o4r = obj.odi4 && obj.odi4.rate != null ? obj.odi4.rate : null;
              var o3r = obj.odi3 && obj.odi3.rate != null ? obj.odi3.rate : null;
              /* null, not 0 — see computeAHIestimates: substituting 0 for an unmeasured DesSev
                 drops its term from the Kulkas estimate and under-reports AHI. */
              var dsev = obj.desSev && obj.desSev.desSev != null ? obj.desSev.desSev : null;
              var t95 = obj.stats && obj.stats.t95pct != null ? obj.stats.t95pct : null;
              /* A summary line carries the gated ODI-3 only. The ungated term cannot come from it. */
              var est = obj.ahiEst || (obj.research && obj.research.ahiEst) || {};
              var o3u = typeof est.odi3uRate === 'number' ? est.odi3uRate : null;
              var hrs = typeof est.ahiLapatMeasuredHr === 'number' ? est.ahiLapatMeasuredHr : null;
              return attachLapatA2a(computeAHIestimates(o4r, o3r, dsev, t95), o3u, hrs);
            } catch (_e) {
              return null;
            }
          })(),
          _fromJSONL: true
        };
        // Generate Smart Summary for JSONL imports too (tabs were missing).
        try {
          night.summary = /** @type {any} */ (computeSmartSummary(night));
        } catch (_e) {
          night.summary = null;
        }
        results.push(night);
      } catch (e) {
        if (parsed) unloaded.failed++;
        else unloaded.malformed++;
        console.warn('[O2Ring] suppressed error:', e);
      }
    });
    return results;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  SELF-INGEST — reload OxyDex's OWN export as a REVIEW-MODE clinical view
  //  (SELF-INGEST-2026-06-27-BRIEF · prerequisite: the v2.0 envelope)
  // ───────────────────────────────────────────────────────────────────────────
  //  Let a user drop OxyDex's own ganglior.node-export back into OxyDex to get a
  //  faithful, print/PDF-able CLINICAL SUMMARY (findings · KPIs · event timeline ·
  //  evidence badges) to bring to a doctor WITHOUT the raw dataset — showing what
  //  was computed AT EXPORT TIME, never recomputing, re-grading, or re-stamping.
  //
  //  WHY THIS WAS BROKEN: the v2.0 envelope starts with '{' and has NO top-level
  //  date/stats (those live in nights[]) — so parseJSONL (whose array-flatten
  //  branch only fires on a leading '[', and whose line loop needs obj.date &&
  //  obj.stats) returns [] for it, and readFile's single-object branch (needs
  //  .date) misses it too. The fleet's own export was therefore NOT self-reloadable
  //  into its own app. oxyLoadOwnExport closes that.
  //
  //  PURE + DOM-FREE: returns a structured result; the app glue (readFile →
  //  handleFiles → renderAll) sets window._oxyReview, paints the review banner,
  //  greys raw-only panels, and renders the clinical summary. Tested directly in
  //  BOTH runners via OxyDex.loadOwnExport. This path must NEVER call
  //  GangliorProvenance.stamp() — a reload is a VIEW of a past computation, stamped
  //  with the build that MADE it, not a fresh computation (SELF-INGEST §3).
  function oxyLoadOwnExport(json) {
    // 1 · detect — a ganglior.node-export at all?
    if (!(json && json.schema && json.schema.name === 'ganglior.node-export'))
      return { ok: false, reason: 'not-node-export', message: 'Not a node-export \u2014 drop a raw O2Ring CSV, or OxyDex\u2019s own .json export.' };
    // 2 · guard — a node only re-ingests its OWN kind. A foreign export is REJECTED with a redirect
    //     message (mirrors the Integrator's detectNode), never silently coerced.
    var node = ((json.schema.node || '') + '').trim();
    if (node !== 'OxyDex')
      return {
        ok: false,
        reason: 'foreign-node',
        node: node,
        message: 'This is a ' + (node || 'non-OxyDex') + ' export \u2014 open it in ' + (node || 'its own node') + ', or drop it into the Integrator to fuse.'
      };
    // 3 · unwrap to the derived layer — nights[] (a single-record export = the object itself). Reuse
    //     the EXISTING parseJSONL per-element reconstruction (its array-flatten branch) verbatim: no new
    //     parse path, no recompute beyond the deterministic stored-scalar MOS/AHI derive parseJSONL
    //     already does (every nights[] element carries obj.date && obj.stats, so each rebuilds).
    var carrier = Array.isArray(json.nights) ? json.nights : json.date && json.stats ? [json] : [];
    var badDates = carrier.filter(function (el) {
      return el && el.date && el.stats && !oxyNightDateOk(el.date);
    }).length;
    if (badDates) return { ok: false, reason: 'bad-date', message: 'This export holds ' + badDates + ' night(s) with a date that is not YYYY-MM-DD, so OxyDex did not load it.' };
    var nights = typeof parseJSONL === 'function' ? parseJSONL(JSON.stringify(carrier)) : [];
    // Mark review-mode on each reconstructed night (the renderer greys raw-only panels + the dashboard
    // takes the review chrome) and PREFER the export's STORED summary over parseJSONL's deterministic
    // re-derive (SELF-INGEST §3 — prefer the stored value; a divergence is a bug, never silently shown).
    nights.forEach(function (n, i) {
      n._reviewMode = true;
      n._fromExport = true;
      var el = carrier[i];
      if (el && el.date === n.date && el.summary != null) n.summary = el.summary;
    });
    /* A file of ONE night describes that night in `recording` and `timeseries` too. The page reads
       neither, so no series starts a new calculation. A save writes them back as they stand. */
    if (nights.length === 1 && carrier.length === 1) {
      if (json.recording) /** @type {any} */ (nights[0]).fileRecording = json.recording;
      if (json.timeseries) /** @type {any} */ (nights[0]).fileTimeseries = json.timeseries;
    }
    // 4 · preserve provenance / kernel / events / crossNight VERBATIM — the view's provenance IS the
    //     export's; the current build's stamp must NOT be written over it (no GangliorProvenance.stamp()).
    return {
      ok: true,
      reviewMode: true,
      node: node,
      nights: nights,
      events: Array.isArray(json.ganglior_events) ? json.ganglior_events : [],
      provenance: (json.schema && json.schema.provenance) || null,
      generated: (json.schema && json.schema.generated) || null,
      derivedFrom: (json.schema && json.schema.derivedFrom) || null,
      kernel: json.kernel || null,
      crossNight: json.crossNight || null,
      recording: json.recording || null,
      scrubbed: !!(json.schema && json.schema.scrubbed),
      multiNight: nights.length > 1,
      raw: json
    };
  }

  // ── SCRUB FOR SHARING (SELF-INGEST §5) ──────────────────────────────────────────────────────────────
  // De-raw'd \u2260 de-identified: an OxyDex export's schema.provenance.inputs[].name carries the O2Ring
  // DEVICE SERIAL (e.g. "O2Ring S 2100_\u2026csv") + inputs[].sha256. For clinical sharing, return a deep
  // CLONE with those stripped while KEEPING: the full clinical summary (nights[] + ganglior_events[] +
  // crossNight), a COARSE build stamp (buildHash + generated, so provenance integrity survives), and
  // recording.contentId (the identity-free EXPORT-IDENTITY handle — preserved when present; OxyDex does
  // not surface it yet, see SELF-INGEST §10 / EXPORT-IDENTITY-FOLLOWUPS). PURE: never mutates the input.
  // SELF-INGEST §5 · "scrub for sharing" — FOLDED INTO the shared dexScrubExport (D1, SELF-INGEST-FOLLOWUPS
  // executed 2026-07-04). The ONE implementation now lives in dex-export.js; this stays a thin OxyDex alias
  // for the app call site + the namespace/back-compat exports + the §7 tests. The shared version is a strict
  // SUPERSET of the old local copy — it ALSO strips device/serial/model from each per-night recording block
  // in a multi-night series export (a gap the local copy missed). Default ON at the call site since 2026-11-09, so the
  // file a user shares carries no serial; a single-night scrub is byte-identical to the old local result.
  function oxyScrubExport(envelope) {
    if (typeof DexExport !== 'undefined' && DexExport && typeof DexExport.scrubExport === 'function') return DexExport.scrubExport(envelope);
    if (typeof dexScrubExport === 'function') return dexScrubExport(envelope);
    // No scrub, no export: the full envelope must not leave under the name of a scrubbed one.
    throw new Error('OxyDex export refused: the shared scrub did not load.');
  }

  // ═══════════════════════════════════════════
  // HELPERS
  // ═══════════════════════════════════════════
  function avg(a) {
    return (
      a.reduce(function (x, y) {
        return x + y;
      }, 0) / a.length
    );
  }
  /* 🔴 ∅ — HR PRESENCE IS A SEPARATE QUESTION FROM HR QUALITY (residue
     2026-11-08-an-all-empty-hr-column-publishes-zeros-in-the-oxydex-hr-family, tracer audit #4706).
     The O2Ring ships `'- -'` rows, and a header that names no pulse column leaves `r.hr` null while
     `spo2` and `motion` are measured (see the parseCSV note on a header that names its columns). A
     null sums as 0 inside a `reduce`, so the four HR consumers below read an unmeasured pulse as a
     pulse of zero and published a confident label over it. `isFinite(null)` is ALSO true, because
     null coerces to 0, so the presence test is the house `_has`, which reads `v != null` FIRST and
     carries no channel in its name — the SpO2-HR lag below needs the same test on both channels. */
  /* The mean over the PRESENT members of `a` with the count that produced it, or null when the
     window measured nothing. A share of nothing is not 0 (cf. `wasoPct`). */
  function _avgPresent(a) {
    var s = 0,
      c = 0;
    for (var i = 0; i < a.length; i++) {
      if (!_has(a[i])) continue;
      s += a[i];
      c++;
    }
    return c > 0 ? { mean: s / c, n: c } : null;
  }
  /* The SD over the present members, on the present mean. Null when nothing was measured. */
  function _sdPresent(a) {
    var m = _avgPresent(a);
    if (!m) return null;
    var s = 0;
    for (var i = 0; i < a.length; i++) {
      if (!_has(a[i])) continue;
      s += (a[i] - m.mean) * (a[i] - m.mean);
    }
    return Math.sqrt(s / m.n);
  }
  /* The count of present members, for the coverage each HR metric now carries beside its value. */
  function _countPresent(a) {
    var c = 0;
    for (var i = 0; i < a.length; i++) if (_has(a[i])) c++;
    return c;
  }
  function stdDev(a) {
    var m = avg(a);
    return Math.sqrt(
      avg(
        a.map(function (x) {
          return (x - m) * (x - m);
        })
      )
    );
  }
  function fmtDate(d) {
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
  }
  function fmtTime(d) {
    return pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()) + ':' + pad(d.getUTCSeconds());
  }
  function fmtTimeFull(d) {
    return fmtTime(d) + ' ' + pad(d.getUTCDate()) + '/' + pad(d.getUTCMonth() + 1) + '/' + d.getUTCFullYear();
  }
  function pad(n) {
    return n < 10 ? '0' + n : '' + n;
  }
  function shortDate(s) {
    return s.slice(5);
  } // MM-DD from YYYY-MM-DD

  // ═══════════════════════════════════════════════════════════════════════════
  //  HEADLESS PUBLIC COMPUTE SURFACE · OxyDex.compute (Phase 9)
  //  ────────────────────────────────────────────────────────────────────────
  //  SIGNAL-ADAPTER-FOLLOWUPS §4 (the OxyDex leg of the long tail). Split READING
  //  (parseCSV — already pure) from COMPUTING (processNight — pure analysis) and
  //  expose a public entry the Data Unifier + OverDex call in the isolated OxyDex
  //  host: OxyDex.compute(SignalFrame(spo2) | rows | {text,fileMeta}) →
  //  ganglior.node-export. The export is a single-night SUMMARY element (the SAME
  //  shape oxydex-app.js exportJSON emits, now built by the SHARED
  //  oxyBuildNightElement) wrapped as a node-export; the Integrator's adaptOxyDex
  //  synthesizes spo2_desaturation + autonomic_arousal events from
  //  desatProfile/hr_spikes (it always has — OxyDex never emitted top-level
  //  ganglior_events). No paired ECG in the OverDex single-file context, so
  //  ecgFusion/ansAge are null — identical to dropping a raw O2Ring file into
  //  OxyDex with no ECG loaded. oxydex-dsp.js stays grandfathered-impure (the
  //  top-level file-input wiring is guarded so the module LOADS headless).
  // ═══════════════════════════════════════════════════════════════════════════

  // ═══════════════════════════════════════════════════════════════════════════
  //  MEASUREMENT INSTANCE BLOCKS — MEASUREMENT-PROVENANCE-ROADMAP §3, the reference path.
  //  OxyDex is the FIRST emitter of the `measurement` block specified by roadmap §1 and validated by
  //  measurement-block.js (which is NOT bundled here — the emitter writes the shape, the gates validate
  //  it). Four headline metrics, one block each, keyed by the registry id so a reader indexes by name and
  //  every block still carries its own `metricId` (the contract's field). The values are the SAME numbers
  //  the element already carries (stats.meanSpo2 / stats.t90pct / odi4.rate / hb.rate) — the block adds
  //  LINEAGE, never a second computation, so numerical invariance is by construction.
  //
  //  code identity: the running bundle reads its own `data-manifest-hash` / `data-compute-hash` off the
  //  <html> tag (stamped at build time OUTSIDE every inline block by tools/build-core.js, so the stamp is
  //  manifestHash-invariant). A headless source-module run has no bundle and takes `opts.code`; with
  //  neither, `code` is null WITH A REASON (§∅) and the block fails validation loudly rather than naming
  //  a hash it does not have. The regen tool supplies the shipped bundle's hashes, which is what makes a
  //  committed fixture's `code.computeHash` checkable against OxyDex.html.
  //
  //  evidence: `inputHash` is `contentId` — the SignalFrame content address of the decoded SpO2 samples
  //  + t0Ms, the suite's 12-hex input identity (recomputable from the committed CSV; the raw file's
  //  sha256[0:16] sits beside it in provenance.inputs[] / the ledger's inputHashes). `envelopeRef` is the
  //  Acquisition Evidence envelope's session_id when one was attached (Phase C); a CSV/legacy input has
  //  none and SAYS so.
  //
  //  basis (per-INSTANCE derivation kind, NOT the evidence ladder — LEXICON §4b): meanSpo2 and t90 are
  //  statistics read straight off the measured samples → 'measured'; odi4 and hypoxicBurden are computed
  //  through a model (event detection against a baseline; an AUC below a fixed line) → 'derived'.
  // ═══════════════════════════════════════════════════════════════════════════
  function oxyBundleCodeIdentity() {
    try {
      var ds = typeof document !== 'undefined' && document && document.documentElement && document.documentElement.dataset;
      if (ds && /^[0-9a-f]{12}$/.test(String(ds.manifestHash || '')) && /^[0-9a-f]{12}$/.test(String(ds.computeHash || '')))
        return { manifestHash: String(ds.manifestHash), computeHash: String(ds.computeHash) };
    } catch (_e) {}
    return null;
  }
  function oxyBuildMeasurementBlocks(n, opts) {
    opts = opts || {};
    var stats = n && n.stats;
    if (!n || !stats) return null;
    /* The window names what the metric READ. With the settle floor applied it opens at the first
       settled row, and `tEndMs` is already the last row the metrics read. */
    var settled = n.settle && n.settle.applied ? n.settle : null;
    var t0 = settled ? settled.computeStartMs : n.t0Ms != null && isFinite(n.t0Ms) ? n.t0Ms : null;
    var tEnd = n.tEndMs != null && isFinite(n.tEndMs) ? n.tEndMs : null;
    if (t0 == null || tEnd == null || tEnd <= t0) return null; // no placeable window → no block (never fabricate one)
    var code = opts.code && typeof opts.code === 'object' ? { manifestHash: opts.code.manifestHash, computeHash: opts.code.computeHash } : oxyBundleCodeIdentity();
    var acq = n.acquisitionEvidence || null;
    var envelopeRef = acq && acq.session_id ? String(acq.session_id) : null;
    var evidence = {
      envelopeRef: envelopeRef,
      inputHash: n.contentId != null ? n.contentId : null
    };
    if (envelopeRef == null)
      evidence.envelopeReason = acq ? 'acquisition envelope attached without a session_id' : 'no acquisition envelope for this input (CSV / legacy path — the envelope joins on the .dat session_id)';
    if (evidence.inputHash == null) evidence.inputReason = 'contentId unavailable (SignalFrame not co-loaded)';
    var window = {
      startTMs: t0,
      endTMs: tEnd,
      clockDomain: 'device',
      timingSource: n.timingSource || 'device',
      spreadMs: null,
      spreadReason:
        n.rtcOffsetS != null && isFinite(n.rtcOffsetS)
          ? 'single device clock; the host offset is DECLARED on recording.rtcOffsetS, never applied (no second stamp per sample to spread against)'
          : 'single device clock — the O2Ring RTC is the only timebase on this input; no host stamp to measure spread against'
    };
    var quality = {
      n: settled ? settled.endRow - settled.firstRow : stats.n != null ? stats.n : null,
      durationMin: settled ? +((tEnd - t0) / 60000).toFixed(1) : stats.durationMin != null ? stats.durationMin : null
    };
    var mk = function (metricId, value, basis) {
      if (value == null || typeof value !== 'number' || !isFinite(value)) return null; // unmeasured ⇒ no block
      var b = {
        metricId: metricId,
        value: value,
        window: window,
        sourceChannel: 'O2Ring:spo2',
        code: code,
        evidence: evidence,
        basis: basis,
        quality: quality,
        uncertainty: null,
        uncertaintyReason: 'not estimated — this node carries no uncertainty model for whole-night oximetry summaries'
      };
      if (code == null) b.codeReason = 'no bundle identity in this runtime (headless source-module run) — the shipped bundle stamps data-manifest-hash/data-compute-hash; pass opts.code';
      return b;
    };
    var out = {};
    var blocks = [
      ['meanSpo2', stats.meanSpo2, 'measured'],
      ['t90', stats.t90pct, 'measured'],
      ['odi4', n.odi4 ? n.odi4.rate : null, 'derived'],
      ['hypoxicBurden', n.hb ? n.hb.rate : null, 'derived']
    ];
    var any = false;
    for (var i = 0; i < blocks.length; i++) {
      var b = mk(blocks[i][0], blocks[i][1], blocks[i][2]);
      if (b) {
        out[blocks[i][0]] = b;
        any = true;
      }
    }
    return any ? out : null;
  }

  // ═══ SIGNAL QUALITY — the shared table's fourth adopter (SIGNAL-QUALITY-TABLE-2026-11-14 §7) ═════
  /* THE SPINE, RESOLVED AT CALL TIME, as `ppgdex-dsp.js` does it: a module-scope alias would oblige
     every realm that merely LOADS this file to carry `sq-table.js`, and only a rich export and the
     night panel ask for the table. A realm without the file throws here, by name. */
  function _sqSpine() {
    var S = typeof SQTable !== 'undefined' ? SQTable : undefined;
    if (!S) throw new Error('sq-table.js is absent from this realm, so no signal-quality fact can be computed here (SIGNAL-QUALITY-TABLE-2026-11-14 §7.4)');
    return S;
  }
  function _sqCell(value, unit, reason, extra) {
    return _sqSpine().sqCell(value, unit, reason, extra);
  }

  /* THE ONE LANE THIS TABLE READS (§3b). The ring clock log reaches a night through
     `_o2AttachRtcVerification`, which runs for a ring-format file alone. */
  var _OXY_LANES = {
    rtcLog: function (n, h) {
      if (n && (n.timingSource || n.rtcResetSuspect || (n.rtcDrift && n.rtcDrift.anchors > 0))) return { state: 'read', reason: null };
      if (n && n.rtcDrift) return { state: 'not-read', reason: 'the reader ran and placed no row: the log that arrived holds no clock read inside or near this night' };
      if (n && n.rtcSidecarReason) return { state: 'not-read', reason: n.rtcSidecarReason };
      if (n && n._o2BinSource !== true) return { state: 'not-read', reason: 'the reader runs for a ring-format file, and this night arrived in another format' };
      return { state: 'absent', reason: h.absentWhy('_RTCLOG.csv', 'the drift of the ring clock over this night is unknown') };
    }
  };

  /* THE SIDECAR LEDGER'S ROWS. The names are a projection of the registry in
     `tools/sidecar-census.mjs`, and the `sidecar-census` gate reds when this list drops one. */
  var _OXY_NO_POLAR = 'the box writes it beside a chest or armband stream, which this node does not ingest';
  var _OXY_NIGHT_LOG = 'which binds to no stream, and no reader stands here';
  var _OXY_SIDECAR_LEDGER = [
    { key: 'PPGRUNS', file: '_PPGRUNS.txt', label: 'Signal gaps — optical', state: 'not-applicable', reason: _OXY_NO_POLAR },
    { key: 'PPGSEAMS', file: '_PPGSEAMS.txt', label: 'Clock jumps — optical', state: 'not-applicable', reason: _OXY_NO_POLAR },
    { key: 'ACCRUNS', file: '_ACCRUNS.txt', label: 'Signal gaps — motion', state: 'not-applicable', reason: _OXY_NO_POLAR },
    {
      key: 'PPG2WRUNS',
      file: '_PPG2WRUNS.txt',
      label: 'Signal gaps — optical, 2nd stream',
      state: 'not-read',
      reason: 'the waveform card of this node reads it beside the two-wavelength stream, and no cell of this table does'
    },
    { key: 'ACCRAWRUNS', file: '_ACCRAWRUNS.txt', label: 'Signal gaps — motion, raw stream', state: 'not-applicable', reason: _OXY_NO_POLAR },
    { key: 'ACCSEAMS', file: '_ACCSEAMS.txt', label: 'Clock jumps — motion', state: 'not-applicable', reason: _OXY_NO_POLAR },
    { key: 'ECGRUNS', file: '_ECGRUNS.txt', label: 'Signal gaps — ECG', state: 'not-applicable', reason: _OXY_NO_POLAR },
    { key: 'ECGSEAMS', file: '_ECGSEAMS.txt', label: 'Clock jumps — ECG', state: 'not-applicable', reason: _OXY_NO_POLAR },
    { key: 'HRSEAMS', file: '_HRSEAMS.txt', label: 'Clock jumps — heart rate', state: 'not-applicable', reason: _OXY_NO_POLAR },
    { key: 'PPISEAMS', file: '_PPISEAMS.txt', label: 'Clock jumps — beat intervals', state: 'not-applicable', reason: _OXY_NO_POLAR },
    { key: 'RADIOCLOCK', file: '_RADIOCLOCK.csv', label: 'Radio clock log', state: 'not-read', reason: 'a log of the radio clock, ' + _OXY_NIGHT_LOG },
    { key: 'LINK', file: '_LINK.csv', label: 'Bluetooth link log', state: 'not-read', reason: 'one file per night, ' + _OXY_NIGHT_LOG },
    { key: 'RTCLOG', file: '_RTCLOG.csv', label: 'Ring clock log', lane: 'rtcLog' },
    {
      key: 'OXYFRAME',
      file: '_OXYFRAME.txt',
      label: 'Ring contact log',
      state: 'not-read',
      reason: 'the box writes the finger-contact flag of each ring frame here, and this node has no reader for it'
    },
    { key: 'CLOCK', file: '_CLOCK.csv', label: 'Host clock log', state: 'not-read', reason: 'a journal of what disciplined the host clock, ' + _OXY_NIGHT_LOG },
    { key: 'PMDARRIVAL', file: '_PMDARRIVAL.csv', label: 'Packet arrival log', state: 'not-applicable', reason: _OXY_NO_POLAR },
    { key: 'CLOCKSYNC', file: 'CLOCKSYNC.csv', label: 'Device clock sync log', state: 'not-read', reason: 'a log of each clock-sync event and its skew, and no reader stands here' },
    { key: 'PMDNEG', file: 'PMDNEG.csv', label: 'Stream rate agreement log', state: 'not-applicable', reason: _OXY_NO_POLAR },
    { key: 'STARTS', file: 'STARTS.csv', label: 'Daemon start log', state: 'not-read', reason: 'a journal of each daemon start, ' + _OXY_NIGHT_LOG },
    { key: 'WORN', file: 'WORN.csv', label: 'Wear state log', state: 'not-read', reason: 'a journal of the wear state of each device, ' + _OXY_NIGHT_LOG },
    { key: 'WEDGEFIRE', file: 'WEDGEFIRE.csv', label: 'Device wedge log', state: 'not-read', reason: 'a journal of each device the box found wedged, ' + _OXY_NIGHT_LOG },
    { key: 'ADAPTERHCI', file: 'ADAPTERHCI.csv', label: 'Radio health log', state: 'not-read', reason: 'a health report for each radio, ' + _OXY_NIGHT_LOG },
    { key: 'OXYLIFE', file: 'OXYLIFE.csv', label: 'Ring lifecycle log', state: 'not-read', reason: 'the ring writes this lifecycle journal, and this node has no reader for it' },
    { key: 'SESSIONDETECT', file: 'SESSIONDETECT.csv', label: 'CPAP session detector log', state: 'not-applicable', reason: 'the CPAP shadow runner writes it, and this node ingests no CPAP stream' },
    { key: 'AS11CLOCK', file: 'AS11CLOCK.csv', label: 'CPAP device clock log', state: 'not-applicable', reason: 'the CPAP clock discipline writes it, and this node ingests no CPAP stream' }
  ];

  /* A NIGHT THAT CAME BACK FROM AN EXPORT HOLDS NO SAMPLE, so no cell of the table exists for it. The
     caller gets `null` and prints this sentence, never a table of invented absences. */
  var OXY_SQ_NO_CENSUS = 'no-census: this night carries no sample census, because it came from an export and not from a recording';

  /* ── THE TEN FACTS, PER CHANNEL (§3) ─────────────────────────────────────────────────────────────
     Three channels: SpO2, pulse rate and motion, the three columns a ring night carries. Each cell
     that holds no number names its reason and its state (owner ruling 2026-11-27, board #9467):
     `failed` draws with the reason, and `not-applicable` is a fact that cannot exist here. */
  function oxySignalQuality(n, opts) {
    opts = opts || {};
    var q = n && n.sqCensus;
    if (!q) return null;
    var NA = { state: 'not-applicable' };
    var U = {
      sqi: 'mean quality score, 0 to 1',
      cov: '% of the recorded envelope with a reading',
      timing: 'ppm of the device rate against the host axis',
      drift: 'ppm of the night rate against a named reference',
      snr: 'ratio of in-band to out-of-band power',
      mains: 'ratio of mains-band to in-band power',
      rail: 'samples at the rail'
    };
    var NO_SQI = 'no-score: the ring states no quality value beside its readings, and this node scores none';
    var NO_TIMING = 'one-clock: every row of a ring night carries the ring’s own stamp and no host stamp, so no rate exists per sample — the night drift reads the ring clock log instead';
    var NO_SPECTRUM = 'no-waveform: this channel is one derived number a second, so it has no signal band and no mains band';
    var wins = Array.isArray(n.tchEpochs) ? n.tchEpochs : null;
    var split = Array.isArray(n.clockSeamRefusals) ? n.clockSeamRefusals.length : 0; // absence-ok: the night writes the list only when a seam refused a window, so no list is a count of none

    function coverage(c) {
      var ok = q.expected != null && q.expected > 1;
      return _sqCell(
        ok ? Math.min(100, (100 * c.atStamp) / q.expected) : NaN,
        U.cov,
        q.backwards
          ? 'clock-seam: the stamps of this recording run backwards, so its envelope has no length to take a share of'
          : 'too-short: this recording holds fewer than two stamps, so it has no envelope',
        { samples: c.samples, rows: q.rows, expected: q.expected, stepSec: q.stepSec, spanMs: q.spanMs }
      );
    }
    function epochs(field) {
      var held = wins
        ? wins.filter(function (w) {
            return w && typeof w[field] === 'number' && isFinite(w[field]);
          }).length
        : NaN;
      return _sqCell(held, 'windows', 'no-walk: this night holds no five-minute window series', { of: wins ? wins.length : null, splitBySeam: split });
    }
    function flat(c, unit, extra) {
      var tooShort = c.samples < q.minSamples;
      var undecided = !tooShort && c.undecidedRuns > 0;
      return _sqCell(
        tooShort || undecided ? NaN : (100 * c.flatSamples) / c.samples,
        unit,
        tooShort
          ? 'too-short: ' + c.samples + ' readings, and a constant run says nothing under ' + q.minSamples
          : 'no-pulse: ' + c.undecidedRuns + ' long constant run(s) hold no pulse reading, so a resting sleeper and a dead sensor cannot be told apart',
        Object.assign({ runs: c.flatRuns, samples: c.flatSamples, of: c.samples, runLimitSamples: c.bar }, extra || {})
      );
    }
    function rail(why) {
      return _sqCell(NaN, U.rail, why, NA);
    }
    function column(stream, scope, cells) {
      return Object.assign({ stream: stream, scopeNote: scope, inputNote: null }, cells);
    }
    /* A COLUMN THE RECORDING DOES NOT HOLD is ten absences with one cause. */
    function noInput(stream, why) {
      var out = { stream: stream, scopeNote: null, inputNote: why };
      [
        ['nodeSqi', U.sqi],
        ['coverage', U.cov],
        ['epochs', 'windows'],
        ['timing', U.timing],
        ['drift', U.drift],
        ['reference', 'difference against a second instrument'],
        ['flatline', '% of samples'],
        ['rail', U.rail],
        ['snr', U.snr],
        ['mains', U.mains]
      ].forEach(function (f) {
        out[f[0]] = _sqCell(NaN, f[1], why, NA);
      });
      out.sidecarEffect = effect([]);
      return out;
    }
    function effect(changed) {
      return {
        changed: changed,
        unchanged: ['nodeSqi', 'coverage', 'epochs', 'timing', 'drift', 'reference', 'flatline', 'rail', 'snr', 'mains'].filter(function (k) {
          return changed.indexOf(k) < 0;
        }),
        how: changed.length
          ? 'the drift cell is computed from the rows of the ring clock log and from nothing else, and no other cell reads a sidecar'
          : 'no cell of this column reads a sidecar, so its value before and after one is the same number',
        population: 'the call graph of this table, read cell by cell; the claim is structural and no run was diffed',
        measuredOn: null
      };
    }

    var d = n.rtcDrift || null;
    var drift = _sqCell(
      d && typeof d.ppm === 'number' ? d.ppm : NaN,
      U.drift,
      d ? d.reason : n.rtcSidecarReason || 'no-time-reference: no ring clock log reached this node with this night, so nothing holds the ring clock against a second one',
      {
        reference: d ? d.reference : null,
        sign: 'positive means the ring clock runs slow against the host',
        anchors: d ? d.anchors : null,
        spanMs: d ? d.spanMs : null,
        resolutionPpm: d ? d.resolutionPpm : null,
        ppmEstimator: d ? d.ppmEstimator : null,
        ppmUncertainty: d ? d.ppmUncertainty : null,
        readsBeforeLastSet: d ? d.readsBeforeLastSet : null
      }
    );
    var ONE_CLOCK = 'one-clock: one ring clock stamps all three columns, so its drift is stated once, on the SpO₂ column';

    var out = { epochSec: 300, channels: {} };
    out.channels.spo2 = column('oximetry:spo2', 'This column describes the SpO₂ value the ring states each second, over the whole recording and before the settle cut.', {
      nodeSqi: _sqCell(NaN, U.sqi, NO_SQI, NA),
      coverage: coverage(q.channels.spo2),
      epochs: _sqCell(NaN, 'windows', 'no-walk: the five-minute walk of this node reads pulse and motion, and it places no SpO₂ window', NA),
      timing: _sqCell(NaN, U.timing, NO_TIMING, NA),
      drift: drift,
      reference: _sqCell(NaN, '% SpO₂ against a second oximeter', 'no-reference: no second oximeter reaches this node, and the waveform trend is the same sensor read again', NA),
      flatline: flat(q.channels.spo2, '% of samples in a run where SpO₂ and pulse both hold one value', {
        plateauRuns: q.channels.spo2.plateauRuns,
        plateauSamples: q.channels.spo2.plateauSamples
      }),
      rail: rail('legal-ceiling: 100 % is a legal SpO₂ reading, so a sample at the top of the scale is no clip'),
      snr: _sqCell(NaN, U.snr, NO_SPECTRUM, NA),
      mains: _sqCell(NaN, U.mains, NO_SPECTRUM, NA),
      sidecarEffect: effect(['drift'])
    });
    out.channels.pulse = q.channels.hr.samples
      ? column('oximetry:pulse', 'This column describes the pulse rate the ring states each second, after this node removes the readings its artifact rule names.', {
          nodeSqi: _sqCell(NaN, U.sqi, NO_SQI, NA),
          coverage: coverage(q.channels.hr),
          epochs: epochs('hr'),
          timing: _sqCell(NaN, U.timing, NO_TIMING, NA),
          drift: _sqCell(NaN, U.drift, ONE_CLOCK, NA),
          reference: _oxyPulseReference(opts.ecgFusion),
          flatline: flat(q.channels.hr, '% of samples in a run of equal pulse readings'),
          rail: rail('no-range: the ring declares no full-scale range for its pulse rate, so no rail is known'),
          snr: _sqCell(NaN, U.snr, NO_SPECTRUM, NA),
          mains: _sqCell(NaN, U.mains, NO_SPECTRUM, NA),
          sidecarEffect: effect([])
        })
      : noInput('oximetry:pulse', 'no-input: this recording holds no pulse reading');
    out.channels.motion = q.channels.motion.samples
      ? column('oximetry:motion', 'This column describes the motion count the ring states each second. The count has no declared unit.', {
          nodeSqi: _sqCell(NaN, U.sqi, NO_SQI, NA),
          coverage: coverage(q.channels.motion),
          epochs: epochs('motionIndex'),
          timing: _sqCell(NaN, U.timing, NO_TIMING, NA),
          drift: _sqCell(NaN, U.drift, ONE_CLOCK, NA),
          reference: _sqCell(NaN, 'difference against a second instrument', 'no-reference: no second motion sensor is held against this column', NA),
          flatline: flat(q.channels.motion, '% of samples in an unbroken non-zero stretch'),
          rail: rail('no-range: the ring declares no full-scale range for its motion count, so no rail is known'),
          snr: _sqCell(NaN, U.snr, NO_SPECTRUM, NA),
          mains: _sqCell(NaN, U.mains, NO_SPECTRUM, NA),
          sidecarEffect: effect([])
        })
      : noInput('oximetry:motion', 'no-input: this recording holds no motion reading');
    var rr = Object.assign({}, n, { captureOrigin: _sqSpine().sqCaptureOrigin(n.fname || '') });
    out.sidecars = _OXY_SIDECAR_LEDGER.map(function (row) {
      return _sqSpine().sqLedgerRow(row, rr, _OXY_LANES);
    });
    return out;
  }

  /* The one cell of the table that a second instrument fills. */
  function _oxyPulseReference(ecgFusion) {
    var x = ecgFusion && ecgFusion.hrCrossCheck ? ecgFusion.hrCrossCheck : null;
    var dBpm = x && typeof x.deltaBpm === 'number' && isFinite(x.deltaBpm) ? x.deltaBpm : null;
    return _sqCell(
      dBpm != null ? Math.abs(dBpm) : NaN,
      'bpm between the mean pulse rate and the mean ECG heart rate',
      x ? 'no-mean: the paired ECG night reached this node and one of the two mean rates is absent' : 'no-reference: no paired ECG night reached this node, so no second instrument holds this rate',
      { signedDeltaBpm: dBpm, ringMeanBpm: x ? x.oxyMeanHr : null, ecgMeanBpm: x ? x.ecgMeanHr : null }
    );
  }
  /* A night from a file keeps the table of its file. An ECG night that is paired now fills one cell of it, and
     the old cell would say that no ECG night was there. A pulse column with no reading has no such cell. */
  function _oxyFileSqKeys(file, ecgFusion) {
    var ch = file.signalQuality && file.signalQuality.channels;
    if (!ecgFusion || !ch || !ch.pulse || ch.pulse.inputNote) return file;
    var pulse = Object.assign({}, ch.pulse, { reference: _oxyPulseReference(ecgFusion) });
    return Object.assign({}, file, { signalQuality: Object.assign({}, file.signalQuality, { channels: Object.assign({}, ch, { pulse: pulse }) }) });
  }
  function _oxySqKeys(n, ecgFusion) {
    var sq = oxySignalQuality(n, { ecgFusion: ecgFusion });
    return sq ? { signalQuality: sq } : { signalQuality: null, signalQualityReason: OXY_SQ_NO_CENSUS };
  }

  // Per-night node-export ELEMENT — the single source of the export shape, shared
  // by oxydex-app.js exportJSON AND OxyDex.compute. opts: { provenance, kernel,
  // ecgFusion, ansAge, code }. compute() passes ecgFusion/ansAge = null (no paired ECG).
  // The keys of the falls that the self-gate left out of one index. A night with none carries no key.
  function odiLeftOutKeys(odi) {
    if (!(odi.artifactExcluded > 0)) return {};
    return { artifactExcluded: odi.artifactExcluded, ...(odi.artifactFastFall != null ? { artifactFastFall: odi.artifactFastFall } : {}) };
  }
  function oxyBuildNightElement(n, opts) {
    opts = opts || {};
    var _prov = opts.provenance !== undefined ? opts.provenance : null;
    var _kernel = opts.kernel !== undefined ? opts.kernel : null;
    var _ecgFusion = opts.ecgFusion !== undefined ? opts.ecgFusion : null;
    var _ansAge = opts.ansAge !== undefined ? opts.ansAge : null;
    var _limit = oxyProfileLimitBlock(opts.limits, n.profileLimit);
    return {
      date: n.date,
      t0Ms: n.t0Ms != null ? n.t0Ms : null,
      // Present only when the stamps state a zone, so the bytes of a night with no zone do not move.
      ...(n.offsetMin != null ? { offsetMin: n.offsetMin } : {}),
      // The tripwire's own verdict travels with the night (DEVICE-TIME-HANDLING §U3); the two detail
      // lists only when a seam fired, so a clean night's bytes carry one small object, not three.
      clockSeamScan: n.clockSeamScan || null,
      // What the parser could not read ships with the night, clean case included (∅): a reader cannot
      // tell "counted, nothing dropped" from "no counter on this path" unless the clean case says so.
      rowsDropped: n.rowsDropped || null,
      /* ∅ SPARSE COVERAGE TRAVELS WITH EVERY NIGHT, not with single-night exports alone (residue
         `2026-12-05-a-multi-night-oxydex-export-states-no-per-night-coverage`). The night object has
         carried `coverage` since INTEGRATOR-GAP-AWARE-OVERLAP part 2 (`:4235`), and the single-night
         writer puts it on `recording.coverage` (`:10781`). This element wrote no `coverage` key, so
         `adaptOxyDex` read null for every night of a multi-night export, `recSegments` fell back to
         the envelope, and a ring dropout inside such a night counted as recorded time in the overlap
         hours. The key rides the night it describes, where a coverage claim is a claim about ONE
         recording. Written only when the night declares one, so a contiguous night's export bytes do
         not move, and `null` is never spelled as a full-coverage number. */
      ...(n.coverage ? { coverage: n.coverage } : {}),
      /* RICH ONLY, and per night for the reason `coverage` is: a quality claim describes ONE recording.
         A caller that does not ask gets the same bytes as before the key existed. */
      ...(n.fileSignalQuality ? _oxyFileSqKeys(n.fileSignalQuality, _ecgFusion) : opts.rich ? _oxySqKeys(n, _ecgFusion) : {}),
      ...(n.absentReasons ? { absentReasons: n.absentReasons } : {}),
      ...(_limit ? { profileLimit: _limit } : {}),
      ...(n.sessionSplit ? { sessionSplit: n.sessionSplit } : {}),
      ...(n.startSource ? { startSource: n.startSource } : {}),
      ...(Array.isArray(n.clockSeams) && n.clockSeams.length ? { clockSeams: n.clockSeams } : {}),
      ...(Array.isArray(n.clockSeamRefusals) && n.clockSeamRefusals.length ? { clockSeamRefusals: n.clockSeamRefusals } : {}),
      contentId: n.contentId != null ? n.contentId : null,
      file: n.fname,
      provenance: _prov,
      kernel: _kernel,
      stats: n.stats,
      summary: n.summary || null,
      /* OX-6 S1 — the struck count travels with the count it was subtracted from. `count` is the
         desaturations that survived the perfusion self-gate; a reader of `{ rate, count }` alone
         cannot tell 36 events from 48 events with 12 struck. The key is written only when the gate
         struck one, which is the same condition under which the night object carries it. */
      odi4: n.odi4 ? { rate: n.odi4.rate, count: n.odi4.count, ...odiLeftOutKeys(n.odi4) } : null,
      odi3: n.odi3 ? { rate: n.odi3.rate, count: n.odi3.count, ...odiLeftOutKeys(n.odi3) } : null,
      hrv: n.hrv,
      hypoxicBurden: n.hb,
      // roadmap §3 — per-instance lineage for the four headline metrics (keyed by registry id)
      measurement: n.fileMeasurement || oxyBuildMeasurementBlocks(n, { code: opts.code }),
      motionProfile: {
        motionPct: n.stats ? n.stats.motionPct : null,
        // §3 — present ONLY on a faulted night, so no healthy export moves. Without it a null
        // motionPct is indistinguishable from an oximeter that never had a motion column.
        ...(n.stats && n.stats.motionColumnStuck ? { columnStuck: true } : {}),
        arousalIndex: n.motion ? n.motion.arousalIndex : null,
        restlessWindows: n.motion ? n.motion.restlessWindows : null,
        totalWindows: n.motion ? n.motion.totalWindows : null,
        windows: n.motion && n.motion.windows ? n.motion.windows : []
      },
      sleepQuality: n.motSleep || null,
      desatProfile: n.desat || null,
      hrProfile: n.hrProf || null,
      crossSignal: n.cross || null,
      spo2Advanced: n.spo2Adv || null,
      hrAdvanced: n.hrAdv || null,
      composite: n.comp || null,
      sbii: n.sbii || null,
      pred3p: n.pred3p || null,
      desSev: n.desSev || null,
      ctPrecise: n.ctPrec || null,
      sleepStability: n.stab ? { score: n.stab.score, grade: n.stab.grade, components: n.stab.components } : null,
      artifact: n.stats ? { hrSamplesCleaned: n.stats.artifactHrCleaned, clockSpikesRemoved: n.stats.artifactSpikesRemoved } : null,
      hr_spikes: { count: n.spikes ? n.spikes.length : null, events: Array.isArray(n.spikes) ? n.spikes : [], periodicity: n.period },
      oscillations: n.osc,
      flags: (n.flags || []).map(function (f) {
        return f.code;
      }),
      newMetrics: {
        spo2Drift: n.spo2Drift || null,
        odi2: n.odi2 || null,
        odiMeanBaseline: n.odiMeanBl || null,
        spo2Overshoot: n.spo2Over || null,
        spo2Ac1: n.spo2Ac1 || null,
        hrFreqBands: n.hrFreq || null,
        respRate: n.respRate || null,
        hrAsymmetry: n.hrAsym || null,
        hrQuartiles: n.hrQuart || null,
        spo2HRLag: n.spo2HRLag || null,
        spikeDecay: n.spkDecay || null,
        spikeUndershoot: n.spkUnder || null,
        spikeRiseRate: n.spkRise || null,
        dataGaps: n.dataGaps || null,
        hrFlatlines: n.hrFlat || null,
        spo2Ceiling: n.spo2Ceil || null,
        odri: n.odri || null,
        spo2Pct: n.spo2Pct || null,
        spo2PctReason: n.spo2Pct ? null : n.spo2PctReason || null,
        spo2Shape: n.spo2Shape || null,
        hrCV: n.hrCV || null,
        hypDose: n.hypDose || null,
        t88t85: n.t88t85 || null,
        lcsp: n.lcsp || null,
        poincare: n.poincare || null,
        o2hrEff: n.o2hrEff || null,
        condSpo2: n.condSpo2 || null,
        nadirTrend: n.nadirTrend || null,
        iei: n.iei || null,
        recovCV: n.recovCV || null,
        hrNadirT: n.hrNadirT || null,
        spo2NadirT: n.spo2NadirT || null,
        rmssdArc: n.rmssdArc || null,
        spk50Rec: n.spk50Rec || null,
        stageProxy: n.stageProxy || null,
        // INTEGRATOR-COMPARATORS A4 — asleep or awake over the night, as runs. A null run is a gap.
        sleepWake: n.sleepWake || null,
        ...(n.sleepWakeReason ? { sleepWakeReason: n.sleepWakeReason } : {}),
        vo2est: n.vo2est || null,
        bpProj: n.bpProj || null,
        karv: n.karv || null
      },
      // ── full research coverage (mirrors the CSV; previously JSON-only-missing) ──
      research: {
        tIdx: n.tIdx || null,
        period: n.period || null,
        ct94: n.ct94 || null,
        slopes: n.slopes || null,
        pbMet: n.pbMet || null,
        sleepArch: n.sleepArch || null,
        odi1: n.odi1 || null,
        mos: n.mos || null,
        ahiEst: n.ahiEst || null,
        extras: n.extras || null,
        rolling: n.rolling || null,
        patScore: n.patScore || null,
        dfa: n.dfa || null,
        fft: n.fft || null,
        hrEnt: n.hrEnt || null,
        ssi: n.ssi || null,
        circHR: n.circHR || null,
        spo2Ent: n.spo2Ent || null,
        hypLoad: n.hypLoad || null,
        recIdx: n.recIdx || null,
        breathI: n.breathI || null,
        oxyCrash: n.oxyCrash || null,
        hrnDip: n.hrnDip || null,
        desatAsym: n.desatAsym || null
      },
      // ── paired-ECG fusion + projected ANS age (null when no ECG loaded) ──
      ecgFusion: _ecgFusion || n.fileEcgFusion || null,
      ansAge: _ansAge
    };
  }

  // ── ganglior_events[] builder (OXYDEX-NODE-EXPORT-ENVELOPE-2026-06-27) ───────────────────────
  // ONE source of the OxyDex event stream, shared by exportJSON (app) and OxyDex.compute (headless),
  // so the two paths can never drift. Input = FULL night objects (ascending by time) carrying t0Ms +
  // desat (desatProfile) + oscEpisodes (per-PB-episode onsets stashed by processNight). Emits exactly
  // two honest impulse types — OxyDex infers respiration from an SpO₂ PROXY, it does NOT measure airflow,
  // so the model stays modest:
  //   • desat_event       — one per SURVIVING (non-artifact) scored desaturation
  //   • periodic_breathing — one per detected oscillation/Cheyne-Stokes episode (weaker, lower tier)
  // Tier is a NODE fact resolved by CONSUMERS from OXY_REGISTRY (desat→odi4/odi3, PB→periodicBreathing);
  // it is NOT written into the event. conf is a CONTINUOUS per-event certainty (≠ tier, §2). Clock
  // Contract §6: every event carries BOTH t "HH:MM:SS" (UTC getters) and absolute floating tMs,
  // chronological + monotonic across midnight by construction (tMs derives from each night's floating t0Ms).
  function oxyBuildGangliorEvents(nightsChrono) {
    var out = [];
    (nightsChrono || []).forEach(function (n) {
      if (!n) return;
      var t0 = n.t0Ms != null ? n.t0Ms : null;
      if (t0 == null) return; // no clock anchor → cannot place events (never fabricate)
      var stats = n.stats || {};
      var nSamp = stats.n || 0;
      var durMs = stats.durationMin != null ? stats.durationMin * 60000 : null;
      // ∅ the sample interval is MEASURED (duration / samples) or unknown — never an assumed 1 Hz. Unknown places
      // no stamp-less event: like a missing t0 above, an event that cannot be placed is not emitted.
      var dt = durMs && nSamp ? durMs / nSamp : null;
      // 1) desat_event — from desatProfile.events (already artifact-gated, pulseValid≥floor)
      var dp = n.desat || null;
      var devs = dp && Array.isArray(dp.events) ? dp.events : [];
      devs.forEach(function (d) {
        if (!d || d.artifact) return; // self-gated artifacts are never on the bus (belt + braces)
        var idx = d.nadirIdx != null ? d.nadirIdx : d.startIdx != null ? d.startIdx : null;
        if (idx == null) return;
        // §8: prefer the event's OWN parsed row stamp. The index→time fallback is a uniform stretch that
        // is only correct on a gapless recording; on a lossy night it drifts by minutes (see the stamp
        // note in computeDesaturationProfile). Keep it ONLY for a legacy event with no stamp.
        var tMs = d.tMs != null ? d.tMs : dt != null ? t0 + idx * dt : null;
        if (tMs == null) return;
        out.push({
          t: fmtTime(new Date(tMs)),
          tMs: tMs,
          impulse: 'desat_event',
          node: 'OxyDex',
          conf: oxyDesatConf(d),
          /* roadmap §2/§3 — the event names the night that produced it: `inputHash` is the recording's
             contentId, `evidenceRef` the attached acquisition envelope's session_id (null on a CSV/legacy
             input). The event carries no reason for a null: the measurement blocks of the same night do, as
             `envelopeReason` and `inputReason`. `t`-only / ref-less legacy consumers keep working. */
          evidenceRef: n.acquisitionEvidence && n.acquisitionEvidence.session_id ? String(n.acquisitionEvidence.session_id) : null,
          inputHash: n.contentId != null ? n.contentId : null,
          /* `tMs` is the NADIR — the event's instant for scoring, and that stays the contract. But the
             nadir is the wrong fiducial for TIMING: a desaturation begins when saturation starts
             falling and reaches its nadir a desaturation-duration later, so anything correlating
             desat against another signal measures the coupling PLUS that duration. Measured: the
             apnea->desat transit reads ~59 s off the nadir and ~29 s off the onset, and the ~30 s gap
             is the desaturation itself.

             `startTMs`/`endTMs` were already computed and correctly stamped from the parsed rows
             (see _stampEvent) and were then discarded here — the same loss at the same boundary as
             the SpO2 series. Both are surfaced; null stays null, never an index-derived guess, because
             the index->time fallback drifts by minutes on a lossy night. */
          meta: {
            depth: d.depth != null ? d.depth : null,
            duration: d.duration != null ? d.duration : null,
            recovery: d.recovery != null ? d.recovery : null,
            nadir: d.nadir != null ? d.nadir : null,
            onsetTMs: d.startTMs != null ? d.startTMs : null,
            endTMs: d.endTMs != null ? d.endTMs : null,
            // Gap uncertainty: true/false when known, null when the event
            // predates gap tracking. Null means "unknown", not "gap-free" —
            // we must not fabricate a continuity claim for legacy events.
            hasGap: d.hasGap === true ? true : d.hasGap === false ? false : null,
            missingSec: d.missingSec != null ? d.missingSec : null
          }
        });
      });
      // 2) periodic_breathing — one per detected oscillation episode (window onset)
      var eps = Array.isArray(n.oscEpisodes) ? n.oscEpisodes : [];
      eps.forEach(function (ep) {
        if (!ep) return;
        var tMs = ep.tMs != null ? ep.tMs : ep.startIdx != null && dt != null ? t0 + ep.startIdx * dt : null;
        if (tMs == null) return;
        var W = ep.windowSec != null ? ep.windowSec : (typeof CFG !== 'undefined' && CFG.OSC_WINDOW_SEC) || 300;
        var cross = ep.cross != null ? ep.cross : null;
        // per-episode cycle-length estimate: W seconds / (#crossings/2 oscillations) = 2W/cross (s)
        var cycleLen = cross && cross > 0 ? +((2 * W) / cross).toFixed(1) : null;
        out.push({ t: fmtTime(new Date(tMs)), tMs: tMs, impulse: 'periodic_breathing', node: 'OxyDex', conf: oxyPBConf(ep), meta: { cycleLen: cycleLen, crossings: cross, windowSec: W } });
      });
    });
    out.sort(function (a, b) {
      return a.tMs - b.tMs;
    });
    return out;
  }
  // conf = CONTINUOUS certainty of THIS desaturation (NOT its registry tier — §2 keeps the two axes
  // separate; a 9%- and a 4%-depth dip are both 'validated' but get different conf). Monotone in depth
  // (dominant — a deeper dip is less likely noise), with a mild duration reinforcement and a small
  // recovery-quality bonus (a clean re-rise to baseline reads as a discrete event, not drift). Pinned
  // here so it can never silently equal the tier. Clamped [0,1]. Base term mirrors the Integrator's
  // legacy synthesis (0.45 + min(depth,12)/24) so emitted confidences stay continuous with prior fusion.
  function oxyDesatConf(d) {
    // ∅ depth IS the confidence's base term: an event with no recorded depth has no confidence, never the 0.45 a
    // genuinely shallow dip earns. The Integrator reads a null conf as no effective confidence (integrator-dsp.js).
    // An absent duration / recovery only withholds its small BONUS, which understates, never fabricates.
    if (!d || d.depth == null || !isFinite(d.depth)) return null;
    var depth = d.depth;
    var dur = d && d.duration != null ? d.duration : 0;
    var rec = d && d.recovery != null ? d.recovery : 0;
    var base = 0.45 + Math.min(depth, 12) / 24; // depth 4→0.62 … ≥12→0.95 (dominant)
    var durB = (Math.min(dur, 60) / 60) * 0.05; // up to +0.05 for a ≥60 s sustained dip
    var recB = rec > 0 ? 0.03 : 0; // +0.03 for a clean recovery to baseline
    return +Math.max(0, Math.min(1, base + durB + recB)).toFixed(2);
  }
  // conf for a single PB episode — scales with the window's threshold-crossing count (more zero-
  // crossings = a stronger periodic signature). PB is an epistemically weak DERIVED pattern, so its
  // conf is capped well below a scored desat's ceiling (≤0.6) — honest about the proxy.
  function oxyPBConf(ep) {
    var cross = ep && ep.cross != null ? ep.cross : 0;
    return +Math.max(0.3, Math.min(0.6, 0.3 + (Math.min(cross, 12) / 12) * 0.3)).toFixed(2);
  }

  // SignalFrame(spo2).samples | rows[] | {text,fileMeta} → normalized rows
  // [{tMs, t(Date rebuilt from tMs — cross-realm-safe), spo2, hr, motion}].
  function _oxyEnsureRows(arr) {
    if (!arr || arr.length == null) return null;
    var out = [];
    for (var i = 0; i < arr.length; i++) {
      var r = arr[i];
      if (!r || r.tMs == null) continue;
      /* §∅ — `motion: r.motion || 0` RE-FABRICATED the exact zero this file already fixed at parse
         time, one path over. `parseCSV` deliberately writes `null` when the device has no Motion
         column, and the block at the top of this file records what a 0 there costs, measured on a
         real night with only that column removed:
             motionPct 1.8 → 0 · sleepEff 98.2 → 100 · wasoPct 4 → 0 · stability 22 → 35
         — "the body never moved", published as a perfect motion sub-score. `|| 0` reintroduces all of
         it for every row that reaches OxyDex through `compute`/`oxyComputeNight` instead of through
         the CSV parser: a SignalFrame, a rows array, a self-ingested export. `processNight`'s
         `_motionAbsent` seam tests `r.motion != null`, so it is ALREADY able to handle the honest
         value — it simply never saw one on this path. Note `|| 0` also swallows a real 0 and rewrites
         it as 0, which is why this looked harmless: the fabricated and the genuine case are
         indistinguishable in the output, and only the null one is wrong.

         `pi` was dropped entirely by the same line. `computeStats` computes `meanPi` over rows
         carrying a reading and returns null when none do — correct, and unreachable here, because the
         key never survived the copy. Carried through now; absent stays absent (undefined ⇒ the same
         null-ish the parser writes), so a source without perfusion still reports `meanPi: null`. */
      /* ∅ (OX-3, Tern batch 168 F2) — `hr: r.hr` copied a 0 bpm row through as a MEASURED pulse,
         exactly the fabrication the `motion` clause above records. A 10-min stretch at 0 bpm then
         published `meanHr 55`, `minHr 0`, `hrv.hrFloor 0` and BRADYCARDIA, and it deleted one real
         desaturation: the self-gate stamped it `perfusion-collapse` and `processNight` subtracted it
         from the ODI-4 count, so the night read `odi4.count 11` against 12 for the same rows without
         the zeros. `_pulseOrNull` is the SAME band `parseCSV` reads, so the two roads now agree. */
      out.push({ tMs: r.tMs, t: new Date(r.tMs), spo2: r.spo2, hr: _pulseOrNull(r.hr), motion: r.motion == null ? null : r.motion, pi: r.pi == null ? null : r.pi });
    }
    /* THE PARSER'S OWN FACTS RIDE THE ARRAY, and this copy lost them: a file with half its rows out of
       range reached the export as `rowsDropped: null`, which says that nobody counted. Copied as they
       stand. A row that the loop above skips is no parser drop, so it is not added to the count. */
    ['columnSource', 'rowsDropped', 'stampShape', 'offsetMin'].forEach(function (k) {
      if (arr[k] !== undefined) /** @type {any} */ (out)[k] = arr[k];
    });
    return out;
  }
  function _oxyRowsFromInput(input) {
    if (input == null) return null;
    if (Array.isArray(input)) return _oxyEnsureRows(input);
    if (input.samples != null) return _oxyEnsureRows(input.samples);
    if (input.rows != null) return _oxyEnsureRows(input.rows);
    if (typeof input.text === 'string') return parseCSV(input.text, input.fileMeta || null);
    return null;
  }
  // ── Per-epoch cross-node series (INTEGRATOR-THREE-CORNERED-HAT §2 — OxyDex per-epoch HR) ─────────
  // Bin the cleaned 1 Hz rows into 5-min epochs: hr = MEAN pulse-HR (the estimator measured below;
  // this header said MEDIAN until 2026-11-09, which the body has not done since the 2026-09-17 ruling),
  // motionIndex = MEAN O2Ring motion count. tMin is node-relative (minutes from t0Ms), matching the
  // ECG/PpgDex epochs[] grid so the Integrator's alignTriplet lines them up. A window under 60 s of HR
  // coverage publishes `hr: null` with its `hrN` count beside it and KEEPS its motion; only a window
  // that held neither channel is dropped. PURE; [] when rows/t0Ms absent. The O2Ring's motion
  // column makes this the SECOND per-epoch motion series in the HR triplet → unblocks correlated-TCH ρ.
  /** @param {any[]} rows @param {any} t0Ms @param {any} [grid] @returns {any[]} */
  function oxyBuildEpochSeries(rows, t0Ms, grid) {
    if (!rows || !rows.length || t0Ms == null) return [];
    /* WHERE THE GRID OPENS (EDGE-SETTLE-FLOOR-2026-10-18 §4.2). LAST and optional: absent, the grid
       opens at `t0Ms`. `endMs` is the common end of a fusion window, and no window runs past it. */
    var EP = 300000,
      g0 = grid && Number.isFinite(grid.startMs) ? grid.startMs : t0Ms,
      gEnd = grid && Number.isFinite(grid.endMs) ? grid.endMs : Infinity,
      bins = {}; // 5 min in ms
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      if (!r || r.tMs == null) continue;
      var k = Math.floor((r.tMs - g0) / EP);
      if (k < 0 || g0 + (k + 1) * EP > gEnd) continue;
      var b = bins[k];
      if (!b) {
        b = { hr: [], mo: [] };
        bins[k] = b;
      }
      if (typeof r.hr === 'number' && isFinite(r.hr)) b.hr.push(r.hr);
      if (typeof r.motion === 'number' && isFinite(r.motion)) b.mo.push(r.motion);
    }
    function _median(a) {
      if (!a.length) return null;
      var s = a.slice().sort(function (x, y) {
        return x - y;
      });
      var m = s.length >> 1;
      return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
    }
    function _mean(a) {
      if (!a.length) return null;
      var t = 0;
      for (var j = 0; j < a.length; j++) t += a[j];
      return t / a.length;
    }
    var out = [];
    Object.keys(bins)
      .map(Number)
      .sort(function (a, b) {
        return a - b;
      })
      .forEach(function (k) {
        var b = bins[k];
        /* ∅ — REDUCED HR COVERAGE ANNOTATES THE HR VALUE; IT DOES NOT TAKE THE WINDOW'S OTHER
           CHANNEL WITH IT (owner ruling 2026-09-17; residue
           2026-11-08-absent-oxydex-hr-takes-the-present-channels-out-of-the-export). An epoch is a
           stretch of TIME, and this floor is a statement about ONE of its two channels. Returning
           here published nothing about the motion the device DID record in that window — and on a
           night whose HR column carries no measured pulse it emptied the array, which took the whole
           `timeseries` block to null and lost the 1 Hz SpO2 series with it. The floor still governs
           the VALUE: under 60 samples `hr` is null with its covered count beside it, never a mean
           over a handful of seconds. A clock seam is the OTHER case and still refuses outright
           (:3487) — that is a discontinuity, not reduced coverage. */
        var hrCovered = b.hr.length;
        if (hrCovered < 60 && !b.mo.length) return;
        /* MEAN, NOT MEDIAN — owner ruling 2026-09-17 (D3), measured in R5-HR-TRIPLET-FOLLOWUPS §3.
           OxyDex has no intervals: `parseCSV` yields a 1 Hz RATE column and nothing else, so
           `60000/mean(RR)` — the statistic ECGDex and PpgDex publish — is not computable here. The
           question was which aggregation of a rate series best estimates it, and it was answered over
           726 paired epochs against ECGDex:

               median(rate)  −0.244 bpm   5.7σ   spread SD 1.16   ← shipped until today
               trimmed 20 %  −0.201       4.8σ             1.14
               trimmed 10 %  −0.156       3.6σ             1.17
               trimmed  5 %  −0.113       2.5σ             1.20
               mean(rate)    +0.013 bpm   0.3σ             1.23   ← this

           Monotonic and one-sided: the robustness the median bought cost 0.26 bpm of bias and saved
           6 % of spread. The bias this brief family opened to remove is essentially gone.

           ⚠️ THE THEORETICALLY-CORRECT ESTIMATOR LOSES, AND THE REASON IS MEASURED — do not "fix"
           this to the harmonic mean on theory. For instantaneous rates the harmonic mean equals
           `60000/mean(RR)` exactly, so it should win; it does not (−0.083, 1.9σ). The ring's `pr` is
           ALREADY SMOOTHED — same overall SD as beat-to-beat ECG (4.09 vs 4.19) but 5.1× less
           consecutive-sample jitter (0.256 vs 1.298 bpm) — and applying a convexity correction to a
           series that has already absorbed one over-corrects. */
        var mh = _mean(b.hr),
          mm = _mean(b.mo);
        /* `hrStat` — R5-HR-TRIPLET-FOLLOWUPS. This leg is the ODD ONE on statistic: ECGDex and
           PpgDex both publish 60000/mean(RR), this publishes the median of 1 Hz rates, and the two
           differ by 0.299 bpm on real RR — the size of the bias R5 attributed to the O2Ring itself. */
        out.push({
          tMin: +((g0 + k * EP - t0Ms) / 60000).toFixed(4),
          tMs: g0 + k * EP,
          hr: hrCovered >= 60 && mh != null ? +mh.toFixed(1) : null,
          hrN: hrCovered,
          hrStat: 'mean-rate',
          motionIndex: mm != null ? +mm.toFixed(3) : null
        });
      });
    return out;
  }
  /* THE OXIMETER'S PRIMARY SIGNAL, AT THE RATE IT WAS RECORDED.

     Until now this node exported SpO2 nowhere. The whole timeseries block was 5-minute epochs of
     `{hr, motionIndex}` — 89 rows for a night in which the device recorded ~26,500 SpO2 samples, a
     ~300x reduction applied at the export boundary, not by the sensor. Every cross-node question that
     needs oxygen saturation in time therefore could not be asked: the apnea->desaturation transit
     measurement (WEARABLE-SYNC-APPLIED §3) resolved 3 nights of 39 for exactly this reason — it had a
     dozen `desat_event` timestamps standing in for a continuous signal.

     WHY 1 Hz AND NOT A BINNED SUMMARY — and the measurement that argues the other way.

     1 Hz IS provably oversampled on this corpus. Measured on 2026-07-26 (26,546 samples): only 6.5 %
     of adjacent seconds differ, the median run of an identical value is 8 s, and 2 s bins keeping the
     MINIMUM have a worst-case within-bin spread of 1 percentage point (mean 0.03). Binning to 2 s
     would halve the cost and lose nothing detectable on this night.

     It is still emitted at 1 Hz, because that 8 s figure is a property of ONE subject, ONE oximeter
     and ONE night. A patient with faster desaturations, or a device with less internal averaging than
     the O2Ring's, would be silently degraded by a bin size baked into an export contract — and the
     degradation would be invisible, because the export is all a consumer ever sees. Choosing a rate
     from an n=1 bandwidth measurement is the same generalisation error this suite keeps finding.
     Downsampling later is always available to a consumer; recovering what an export dropped is not.

     `field` (trailing, optional, default 'spo2') selects WHICH per-second column is gridded, so the
     pulse-rate series rides the identical contract rather than a second near-copy of it. Both columns
     come off the SAME row list, and parseCSV drops a row unless BOTH parse and clear their sanity
     bands (spo2 50–100, hr 20–250) — so the two grids share a hole pattern by construction, and a
     consumer may align them index-for-index without re-checking. There is no sentinel to strain out
     here: a −1 / 0 "no reading" never becomes a row in the first place.

     The cost is real and was underestimated once already: the export grows ~80 KB -> ~390 KB, because
     the writers pretty-print (the array alone is 78 KB compact, 156 KB indented). These are local
     files with no network in the path, so the trade is storage against information, and information
     is the thing this node exists to produce.

     A UNIFORM GRID WITH EXPLICIT HOLES, not a list of stamped samples. `startMs` + `hz` + one array is
     both far smaller and unambiguous, and — the part that matters — a second the device never reported
     is `null`, never carried forward and never zero. A fabricated 0 % saturation would be read as the
     most severe desaturation possible; a fabricated hold reads as stable oxygen. Absence is not zero,
     and here it is not stability either. */
  function oxyBuildSpo2Series(rows, t0Ms, field) {
    field = field || 'spo2';
    if (!rows || !rows.length || t0Ms == null) return null;
    var last = null;
    for (var i = rows.length - 1; i >= 0; i--)
      if (rows[i] && rows[i].tMs != null) {
        last = rows[i].tMs;
        break;
      }
    if (last == null || last < t0Ms) return null;
    var n = Math.floor((last - t0Ms) / 1000) + 1;
    if (n < 2 || n > 48 * 3600) return null; // a >48 h grid means a broken stamp, not a long night
    var out = new Array(n);
    for (var q = 0; q < n; q++) out[q] = null;
    for (var j = 0; j < rows.length; j++) {
      var r = rows[j];
      if (!r || r.tMs == null) continue;
      var k = Math.round((r.tMs - t0Ms) / 1000);
      if (k < 0 || k >= n) continue;
      // The LAST sample wins a shared second — deterministic, and matches how the row list is ordered.
      if (typeof r[field] === 'number' && isFinite(r[field])) out[k] = r[field];
    }
    return out;
  }
  // Top-level `timeseries` block — sibling to nights[], where adaptEnvelopeNode reads
  // json.timeseries.epochs[].{hr,motionIndex}. Kept OUT of the per-night element so nights[0] stays
  // byte-identical (the OxyDex equiv fixtures diff nights[0]). Single-recording only (multi-night uses
  // the crossNight longitudinal path, not per-epoch TCH); null only when the night built NONE of the
  // three members, never because one of them is absent.
  function oxyBuildTimeseriesBlock(nightsChrono) {
    var n = nightsChrono && nightsChrono.length === 1 ? nightsChrono[0] : null;
    if (!n) return null;
    if (n.fileTimeseries) return n.fileTimeseries;
    /* ∅ — ONE ABSENT MEMBER NEVER WITHHOLDS THE OTHERS (residue
       2026-11-08-absent-oxydex-hr-takes-the-present-channels-out-of-the-export). The gate used to be
       `epochs` alone, so a night that cleared no 5-min HR floor published no block at all — and the
       1 Hz SpO2 series, which the device measured for every second of it, left the node with it. The
       three members are independent: the block ships when ANY of them exists, each absent one stays
       absent (never empty) so a reader can tell "this export predates the field" from "this night
       could not build it", and an absent `epochs` carries its REASON. */
    var _eps = Array.isArray(n.tchEpochs) && n.tchEpochs.length ? n.tchEpochs : null;
    var _spSeries = Array.isArray(n.spo2Series) && n.spo2Series.length ? n.spo2Series : null;
    var _hrSeries = Array.isArray(n.hrSeries) && n.hrSeries.length ? n.hrSeries : null;
    if (!_eps && !_spSeries && !_hrSeries) return null;
    var block = {
      doc: '5-min epochs — cross-node feed for three-cornered-hat: hr = mean pulse-HR (bpm) or null when under 60 covered samples, hrN = the covered sample count, motionIndex = mean O2Ring motion count. HR-hat 3rd corner (ECG+PPG+Oxy) + a 2nd per-epoch motion series for the correlated-TCH ρ. `epochs` is ABSENT, with `epochsReason` naming why, when no window of the night held either channel.'
    };
    if (_eps) {
      block.epochs = _eps;
    } else {
      /* The named reason, never a borrowed one: a seam scan that refused every window is a
         DISCONTINUITY, and no coverage floor accounts for it. */
      block.epochsReason = Array.isArray(n.clockSeamRefusals) && n.clockSeamRefusals.length ? 'clock-seam' : 'no-channel-in-any-epoch';
    }
    /* ADDITIVE. Consumers that read `epochs` are untouched; `spo2` is a new sibling. Absent rather
       than empty when it cannot be built, so a reader can tell "this export predates the field" from
       "this night had no usable SpO2". */
    if (_spSeries) {
      block.spo2 = {
        doc: 'SpO₂ at the recorded 1 Hz, on a uniform grid from startEpochMs. values[i] is the saturation (%) at startEpochMs + i*1000 ms; null = the device reported no sample for that second — NOT zero and NOT the previous value. Emitted at source rate deliberately: binning is a bandwidth claim this node has not measured.',
        hz: 1,
        n: n.spo2Series.length,
        values: n.spo2Series
      };
    }
    /* ADDITIVE sibling, same grid, same absence rule. This is the O2Ring corner of the per-second
       three-cornered hat: `analysis-stats.js tchSigmasFused(hh, vv, oo, cH, cV, cO)` wants three
       ALIGNED per-second HR series, and the worker assigns this corner `cO = 1` outright ("native
       pulse — a smoothed device integer, cannot over-detect ⇒ trust 1"), so the O2Ring needs no
       confidence channel — only this. Absent rather than empty when unbuildable. */
    if (_hrSeries) {
      block.hr = {
        doc: 'Pulse rate at the recorded 1 Hz, on the SAME uniform grid as spo2 (from startEpochMs). values[i] is the rate (bpm) at startEpochMs + i*1000 ms; null = the device reported no usable sample for that second — NOT zero and NOT the previous value. Index-aligned with spo2.values by construction (a row is kept only if BOTH columns parse and clear their sanity bands). This is the per-second series the three-cornered hat consumes; the 5-min epochs[].hr median is a summary of it, not a substitute — and `median(1 Hz rate)` is NOT the statistic ECGDex publishes (`60000/mean(RR)`), a confound worth ~0.3 bpm (R5-HR-TRIPLET-FOLLOWUPS §3), so do not difference the two nodes’ epoch HR and call it a device bias.',
        hz: 1,
        n: n.hrSeries.length,
        values: n.hrSeries
      };
      if (n.hrWithheld) {
        block.hr.withheld = n.hrWithheld;
        block.hr.withheldDoc =
          'Spans where the device DID report a rate and this node set it to null, each with its reason. pulse-doubled = the ring counted each beat twice. startMs/endMs are the first and last sample (floating ms).';
      }
    }
    return block;
  }
  /* THE AXIS OF THE RING CLOCK LOG, in the field set ECGDex established. One builder for the app's export
     and for `OxyDex.compute`: only the app holds a night with a log attached. It is written only when
     three or more reads built an axis, so a night without the log keeps its export bytes. `applied` is
     false by construction: the log declares a rate, and no stamp of the night moves. */
  function oxyAttachHostAxis(out, night) {
    var d = night && night.rtcDrift && night.rtcDrift.axis ? night.rtcDrift : null;
    if (d)
      out.recording.hostAxis = {
        ok: d.axis.ok,
        applied: false,
        source: 'ring-clock-log',
        anchors: d.anchors,
        ppm: d.ppm,
        ppmReason: d.reason,
        ppmEstimator: d.ppmEstimator,
        independent: d.axis.independent,
        deviceDrawn: d.axis.deviceDrawn,
        spreadMs: d.axis.spreadMs,
        spanMs: d.spanMs,
        stability: d.axis.stability
      };
    return out;
  }

  /* ∅ The axis key of the app's export. It was undefined for two or more nights and for a night with no
     log, so the JSON had no key, as in an older export. A refused axis is `ok: false` with no rate, and
     `ppmReason` names the cause. */
  /* The `recording` block of a night that came from a file, or null. */
  function oxyFileRecording(nights) {
    return (nights && nights.length === 1 && nights[0] && nights[0].fileRecording) || null;
  }
  function oxyHostAxisBlock(nights) {
    var one = nights && nights.length === 1 ? nights[0] : null;
    var made = one ? oxyAttachHostAxis({ recording: {} }, one).recording.hostAxis : null;
    if (made) return made;
    var d = one && one.rtcDrift ? one.rtcDrift : null;
    return {
      ok: false,
      applied: false,
      source: d ? 'ring-clock-log' : null,
      anchors: d && d.anchors != null ? d.anchors : null,
      ppm: null,
      ppmReason: d ? d.reason || 'no-axis' : one ? 'no-ring-clock-log' : nights && nights.length ? 'multiple-nights' : 'no-night'
    };
  }

  /* Why a night is not built, by name (RESIDUE 2026-12-23-oxycomputenight-refuses-a-coarse-file-with-no-reason).
     `oxyComputeNight` answers null for each refusal, so its caller cannot tell an empty file from a
     coarse one. This names the reason: `no-rows`, `cadence-too-coarse` with the words of
     `oxyCadenceRefusal` as `detail`, or `multiple-sessions`. Null when the night is built. */
  function _oxyRowsRefusal(rows) {
    if (!rows || rows.length < 1) return { reason: 'no-rows', detail: 'the input holds no SpO2 row' };
    var coarse = oxyCadenceRefusal(rows);
    if (coarse) return { reason: 'cadence-too-coarse', detail: coarse };
    /* `compute` answers ONE night. The app cuts a file of more than one session with this same splitter
       before it analyses it; this road did not, so two nights became one night with one ODI. */
    var sessions = _o2SplitSessions(rows).length;
    return sessions > 1
      ? { reason: 'multiple-sessions', detail: 'the file holds ' + sessions + ' recording sessions, and this page reads one night from a file; open the file in OxyDex, which reads each session' }
      : null;
  }
  function oxyComputeRefusal(input) {
    return _oxyRowsRefusal(_oxyRowsFromInput(input));
  }
  function oxyComputeNight(input, fname, epochWindow) {
    var rows = _oxyRowsFromInput(input);
    if (_oxyRowsRefusal(rows)) return null;
    return processNight(rows, fname || null, { settle: true, epochWindow: epochWindow || null });
  }

  // Public namespace — the headless surface the orchestrator + app both reach.
  // biome-ignore lint/correctness/noInvalidUseBeforeDeclaration: a hoisted `var` reads as `undefined` here, never a dead zone — the idiom adopts the namespace the bundle may already have defined
  var OxyDex = typeof OxyDex !== 'undefined' && OxyDex ? OxyDex : {};
  OxyDex.compute = function (input, opts) {
    opts = opts || {};
    var fname = opts.fname || (input && input.provenance && input.provenance.files && input.provenance.files[0]) || (input && input.fname) || null;
    var night = oxyComputeNight(input, fname, opts.epochWindow);
    // `opts.refusal === true` asks for the reason by name, in the `{ refused, reason }` shape of
    // signal-orchestrate. Without it the answer stays null, so each older caller reads what it read.
    if (!night) {
      if (opts.refusal !== true) return null;
      var why = oxyComputeRefusal(input) || { reason: 'night-not-built', detail: null };
      return { refused: true, reason: why.reason, detail: why.detail };
    }
    var kfmt = opts.kernel ? { version: opts.kernel.VERSION, hash: opts.kernel.HASH } : null;
    var el = oxyBuildNightElement(night, {
      provenance: opts.provenance !== undefined ? opts.provenance : null,
      kernel: kfmt,
      ecgFusion: null,
      ansAge: null,
      code: opts.code || null,
      rich: opts.rich === true
    });
    var t0 = night.t0Ms != null ? night.t0Ms : null;
    var schema = {
      name: 'ganglior.node-export',
      // 2.1 — the MINOR bump lands with the FIRST EMITTER of the `measurement` block (docs/EXPORT-SHAPES.md);
      // additive, and consumers tolerating its absence remains the contract.
      version: '2.1',
      node: 'OxyDex',
      nodeVersion: '1.0',
      multiNight: false,
      generated: opts.generated || new Date().toISOString(),
      provenance: opts.provenance !== undefined ? opts.provenance : null,
      doc: 'OxyDex single-night SpO₂/oximetry summary computed headless from a SignalFrame(spo2). Emits ganglior_events[] (desat_event from desatProfile + periodic_breathing from oscillation episodes); OxyDex infers respiration from an SpO₂ proxy, not airflow. tMs = floating wall-clock ms (UTC getters); null = unknown, never fabricated.'
    };
    if (opts.ingest) schema.ingest = opts.ingest; // adapter provenance (unifier/OverDex path)
    var _out = {
      kernel: kfmt,
      schema: schema,
      recording: {
        source: 'spo2',
        startEpochMs: t0,
        ...oxySettleExportKeys(night),
        offsetMin: opts.offsetMin != null ? opts.offsetMin : night.offsetMin,
        durationMin: night.stats ? night.stats.durationMin : null,
        beats: night.stats ? night.stats.n : null,
        coveragePct: null,
        /* ── THE SHARED TIMING BLOCK (DEVICE-TIME-HANDLING-2026-10-29-BRIEF U5) ──────────────────
           One shape on every node-export, built by one function (`dex-export.js timingBlock`, which
           carries the field list and the null discipline). The O2Ring writes ONE clock: its rows carry no host stamp
           column, so this node reports `device-only` instead of saying nothing about its timing.
           Guarded like every other `DexExport` reach in this file; `dex-export.js` is inlined in all
           nine bundles and co-loaded by every realm that builds an export, so a `null` here is a
           load-order bug and the export-parity group reds on it rather than letting it pass. */
        /* The U3 tripwire IS this node's seam instrument, so its count travels here rather than
           being inherited from a resync detector the O2Ring path does not have. A scan that refused
           passes its reason, which keeps "never looked" and "looked and refused" apart. */
        timing:
          typeof DexExport !== 'undefined' && DexExport && DexExport.timingBlock
            ? DexExport.timingBlock({
                seams: night.clockSeamScan ? night.clockSeamScan.seams : null,
                seamsReason: night.clockSeamScan ? night.clockSeamScan.reason : null
              })
            : null
      },
      ganglior_events: oxyBuildGangliorEvents([night]),
      timeseries: oxyBuildTimeseriesBlock([night]),
      nights: [el]
    };
    /* SPARSE COVERAGE — INTEGRATOR-GAP-AWARE-OVERLAP part 2. `durationMin` above is the ENVELOPE the
       oximeter spanned; on a night where the ring lost contact it contains time no oximeter was
       recording, and the Integrator divided a confirmed apnea count by all of it. `coveragePct` beside
       it stays null — a different, still-unfilled field, and the two must not be read as each other.
       Assigned conditionally so a contiguous night's export stays byte-identical.
       Kept OUT of the literal deliberately: NODE-EXPORT-RECORDING-DURATION §4.3's gate source-scans
       for a `recording: {` block and reads the duration keys inside it, so the literal must survive
       intact — hoisting it into a variable makes that gate blind. */
    if (night.coverage) _out.recording.coverage = night.coverage;
    /* FINISHED-WORK-IMPROVEMENTS §A 2a — RTC verification against a `*_rtclog.csv` sidecar. Attached
       CONDITIONALLY (same coveragePct posture), so every committed fixture whose input carried no
       sidecar keeps its export bytes intact. `timingSource:'device+host-verified'` and its offset
       land only when the drop-batch matcher found a `read` event within ±12 h of `t0Ms`;
       `rtcResetSuspect:true` marks a battery-event window inside the night and BLOCKS verification
       (a reset's offset is unmeasured by definition). Never a time SHIFT — declare, never correct
       (`oxydex-dsp.js:3235`). */
    if (night.timingSource) _out.recording.timingSource = night.timingSource;
    if (night.rtcOffsetS != null && isFinite(night.rtcOffsetS)) _out.recording.rtcOffsetS = night.rtcOffsetS;
    if (night.rtcVerifiedAtMs != null && isFinite(night.rtcVerifiedAtMs)) _out.recording.rtcVerifiedAtMs = night.rtcVerifiedAtMs;
    if (night.rtcResetSuspect) _out.recording.rtcResetSuspect = true;
    /* ∅ — and WHY no verification is attached, when the reason is a sidecar that held nothing. A
       consumer folding the fleet reads an absent `timingSource` as "nobody read the ring's clock";
       on this one road that reading is wrong, and the key names which. Conditional like the four
       above, so a night decoded without a sidecar keeps its export bytes. */
    if (night.rtcSidecarReason) _out.recording.rtcSidecarReason = night.rtcSidecarReason;
    oxyAttachHostAxis(_out, night);
    /* ── WHETHER A SEAM SIDECAR WAS READ AT ALL — UNCONDITIONALLY ────────────────────────────
       Owner ruling 2026-11-05 (board #3569), re-stated as D17 on 2026-11-06: a recording with no
       seam sidecar reads seam status UNKNOWN, never seam-free, and an export silent about the
       channel is exactly what the ruling refuses. ECGDex established this field set (#4406) and
       PpgDex, MotionDex and PulseDex mirror it; this node published nothing, so a consumer folding
       the fleet read OxyDex's silence as a clean night (audited at board #3933 under
       SEAM-SIDECAR-NODE-COVERAGE-2026-11-06 §6.1, whose remedy is this ANNOTATION, never a reader).
       WHY NO READER. OxyDex ingests one capture-host primary whose writer sits in
       `SEAM_FED_WRITERS` — `write_ppg2w` → `…_PPG2W.txt` — and the ring hands that writer no device
       stamp, so the sidecar never opens (measured 2026-11-06, Osprey, that brief's header). A reader
       would parse a file the box never writes, and PulseDex's `_HRSEAMS` leg shows what a blind
       mirror costs: refusals manufactured from reduced coverage, against the owner's 2026-09-17
       ruling. So this node states the absence in the pre-stated vocabulary and refuses nothing.
       NOT THE U3 TRIPWIRE. That count is this node's OWN notion of a seam and travels in
       `timing.seams` above, licensed as a second observer by `dex-export.js:296-303`. Two observers,
       two blocks: a consumer reading one for the other reads the box's silence as a scan result.
       Assigned LAST and UNCONDITIONALLY, so it moves every OxyDex fixture BY ORDER — a block that
       appears only when a sidecar was read lets a reader count absent blocks as clean nights. */
    _out.recording.validity = Object.assign({}, _out.recording.validity, {
      seams: null,
      seamsExamined: null,
      seamsPlaced: null,
      seamsUnplaced: null,
      seamsBoundMs: null,
      seamsReason: 'no-seam-sidecar'
    });
    return _out;
  };
  OxyDex.computeNight = oxyComputeNight;
  OxyDex.computeRefusal = oxyComputeRefusal;
  OxyDex.buildNightElement = oxyBuildNightElement;
  OxyDex.signalQuality = oxySignalQuality;
  OxyDex.SQ_NO_CENSUS = OXY_SQ_NO_CENSUS;
  OxyDex.sqCensus = oxySqCensus;
  OxyDex.rtcDrift = _oxyRtcDrift;
  OxyDex.attachHostAxis = oxyAttachHostAxis;
  OxyDex.hostAxisBlock = oxyHostAxisBlock;
  OxyDex.fileRecording = oxyFileRecording;
  OxyDex.buildMeasurementBlocks = oxyBuildMeasurementBlocks;
  OxyDex.bundleCodeIdentity = oxyBundleCodeIdentity;
  OxyDex.buildGangliorEvents = oxyBuildGangliorEvents;
  OxyDex.buildTimeseriesBlock = oxyBuildTimeseriesBlock;
  OxyDex.buildEpochSeries = oxyBuildEpochSeries;
  // SELF-INGEST (SELF-INGEST-2026-06-27): the pure self-reload + share-scrub surface, exposed on the
  // namespace so BOTH the app (readFile routing) and the test runners reach the SAME functions.
  OxyDex.loadOwnExport = oxyLoadOwnExport;
  OxyDex.scrubExport = oxyScrubExport;
  // Pure SpO₂ CSV parser exposed on the namespace so the co-load host (signal-orchestrate
  // §3) can hand it to the oxydex-spo2 adapter via ctx.parseCSV WITHOUT a bare global —
  // in the namespaced realm `parseCSV` no longer sprays onto window.
  OxyDex.parseCSV = parseCSV;
  // OXYDEX-HR-ARTIFACT-RUNAWAY-FIX Fix 2: expose the warm-up trim for the regression harness + any
  // headless caller that wants to pre-clean rows the way processNight does.
  OxyDex.trimSensorWarmup = trimSensorWarmup;
  OxyDex.settleExportKeys = oxySettleExportKeys; // EDGE-SETTLE-FLOOR item 3 — one key set for compute and the app
  OxyDex.coverage = oxyCoverage; // INTEGRATOR-GAP-AWARE-OVERLAP part 2 — pure, so the segment derivation is gateable
  OxyDex.cleanArtifactHR = cleanArtifactHR; // exposed for the OXYDEX-HR-ARTIFACT-RUNAWAY-FIX regression gate
  OxyDex.computeGatedNadir = computeGatedNadir; // exposed for the OXYDEX-NADIR-HONESTY regression gate
  // TRIO-BATCH-O2RING-DAT: the O2Ring writes a native .dat beside the vendor CSV, and when the CSV
  // export stops the .dat is all that survives. The browser drop path already decodes it; compute()
  // takes {samples|rows|text} and never bytes, so a headless caller (tools/trio-batch.mjs) needs the
  // SAME decoder rather than a second copy of the 3-byte layout / 0xFFFF trailer / motion×2 rules.
  OxyDex.isO2RingBin = isO2RingBin;
  OxyDex.decodeO2RingBinToCSV = decodeO2RingBinToCSV;
  OxyDex.splitSessions = _o2SplitSessions; // OXS-1 F1 — gateable on its own, ahead of processNight
  OxyDex.binStart = _o2BinStartMs; // the bare instant, the shape every earlier caller reads
  OxyDex.binAnchor = _o2BinAnchor; // OXS-1 F2 — { tMs, source }, so a caller can name the anchor
  // FINISHED-WORK-IMPROVEMENTS §A 2a — RTC sidecar helpers, exposed pure so the test suite can hit
  // them without a browser drop batch or the DSP realm's file-input plumbing.
  OxyDex.parseRingClockLog = parseRingClockLog;
  OxyDex._attachRtcVerification = _o2AttachRtcVerification;
  OxyDex._attachAcqEvidence = _o2AttachAcqEvidence;
  // Waveform SpO₂ (0x05 pair) — pure, exposed for the test suite + headless callers.
  OxyDex.parsePPG2W = parsePPG2W;
  OxyDex.spo2WaveformTrend = spo2WaveformTrend;
  // The `_PPG2WRUNS.txt` validity sidecar reader (SAMPLE-VALIDITY-ENVELOPE §3.2, row `ppg2w`).
  // Exposed so the suite can assert BEHAVIOURAL PARITY against `PPGDSP.parsePinnedRuns` on one text —
  // two copies of a parser are only defensible while a gate holds them to the same answer.
  OxyDex._parsePinnedRuns = _parsePinnedRuns;

  // ════════════════════════════════════════════════════════════════════════
  //  WAVEFORM-DERIVED SpO₂ TREND (owner-ordered ship, 2026-08-20; moved PpgDex→OxyDex same day — OxyDex is the SpO₂ node — experimental tier)
  //  O2RING-RAW-DUAL-WAVELENGTH §1.2④-REOPENED: the 0x05 two-channel ratio tracks the device's own
  //  SpO₂ at corpus scale (19,006 bins, pooled r 0.500, LOO [0.484,0.511], monotonic dose–response;
  //  functionally ch0=IR, ch1=RED). This ships it HONESTLY: per-session SELF-CALIBRATED against the
  //  co-recorded device SpO₂ (a per-device regression, never a universal curve), badged experimental,
  //  and REFUSED (usable:false + reason) when the pair is absent or the session's ratio does not
  //  track. The device SpO₂ is never replaced — the trend is a second, waveform-provenance estimate
  //  rendered beside it.
  // ════════════════════════════════════════════════════════════════════════

  /* ── §∅ / SAMPLE-VALIDITY-ENVELOPE §3.2 row `ppg2w`: READ `…_PPG2WRUNS.txt` ───────────────────
     The capture host has written this sidecar since `writers.py RUN_MIN_BY_STREAM` gained `"ppg2w":
     T_STUCK`, and nothing read it — the same shape #3060 closed for the Verity's `_PPGRUNS`. A
     recorded run is a span the LIVE WRITER saw the signal stuck at one value; §∅ classifies that as
     absent input, and the 2026-09-17 owner ruling says absent input REFUSES rather than annotates,
     because a ratio over a frozen window is a number computable from nothing.

     ⚠️ THIS IS A COPY of `ppgdex-dsp.js parsePinnedRuns`, deliberately, and the alternative was
     measured before choosing. The natural shared home is `signal-frame.js` — and it is inlined by
     **all 10** bundles, so moving the function there moves `manifestHash` and `computeHash` for every
     node, re-verifies every fixture in the suite, and collides in all 11 `provenance/*.json`
     fragments plus both orchestrators with the ECG row of this same brief, which a peer holds in a
     parallel PR. CLAUDE.md §👥.3 is explicit that a shared-spine change lands BEFORE node-local work
     rather than riding on it. So: copy now, held to parity by a gate
     (`OxyDex._parsePinnedRuns` ≡ `PPGDSP.parsePinnedRuns` on one text), consolidation filed as
     residue. A copy with no parity gate would be the defect; a copy with one is a scheduling choice.

     The field names are the PpgDex ones on purpose — the parity assertion is a deep compare, so a
     rename here would make the gate vacuous. */
  function _parsePinnedRuns(text) {
    /* ∅ An absent text is `null`; a PRESENT, EMPTY one is a named refusal, never zero rows — the
       writer stamps its header on open, so 0 bytes is a capture that stopped before the first flush
       (ruling 2026-11-26; the full reading sits on the twin `parsePinnedRuns` in `ppgdex-dsp.js`). */
    if (typeof text !== 'string') return null;
    if (!text.trim()) return { err: 'sidecar-empty' };
    /* The `any` cast is PpgDex's too, and for the same reason: every field starts null and is filled
       from the file, so inference pins each one to `null` and rejects the assignment that is the point. */
    var out = /** @type {any} */ ({
      params: null,
      minRun: null,
      mergeGapMax: null,
      rows: [],
      byChannel: Object.create(null),
      malformed: false,
      emitted: 0,
      runsDetected: null,
      examined: null,
      sawHeader: false,
      comparable: false
    });
    var lines = text.split(/\r?\n/);
    for (var li = 0; li < lines.length; li++) {
      var line = lines[li].trim();
      if (!line) continue;
      if (line.charAt(0) === '#') {
        /* The RULE line. `min_run` is the only field precedence depends on, so it is the only one
           whose absence makes the file uncomparable; the rest are carried for the report. */
        if (!out.params && /\bstream=/.test(line) && /\bmin_run=/.test(line)) {
          out.params = line.replace(/^#\s*/, '');
          var mr = /\bmin_run=(\d+)/.exec(line);
          var mg = /\bmerge_gap_max=(\d+)/.exec(line);
          if (mr) out.minRun = +mr[1];
          if (mg) out.mergeGapMax = +mg[1];
        }
        var fin = /\btotal_runs=(\d+)/.exec(line);
        if (fin) out.runsDetected = (out.runsDetected || 0) + +fin[1];
        var ex = /\bexamined=(\d+)/.exec(line);
        if (ex) out.examined = (out.examined || 0) + +ex[1];
        continue;
      }
      if (/^Phone timestamp;/.test(line)) {
        out.sawHeader = true;
        continue;
      }
      var c = line.split(';');
      if (c.length < 8) {
        out.malformed = true;
        continue;
      }
      /* ∅ — AN EMPTY FIELD IS NOT SAMPLE 0 (Tern #25055, D17). `+''` is 0, so a row with no start
         field became a run from the first sample. The start is a whole number, 0 or more. The count
         is a whole number, 1 or more. A row that states anything else is malformed. */
      if (!/^\s*\d+\s*$/.test(c[3]) || !/^\s*\d+\s*$/.test(c[4]) || !(+c[4] >= 1)) {
        out.malformed = true;
        continue;
      }
      var first = +c[3];
      var n = +c[4];
      var ch = (c[1] || '').trim();
      // ∅ An empty value field is not a run held at 0: the run stays, and its value is null.
      var held = /\S/.test(c[2]) && isFinite(+c[2]) ? +c[2] : null;
      var row = { stream: ch, value: held, first: first, n: n };
      out.rows.push(row);
      if (!out.byChannel[ch]) out.byChannel[ch] = [];
      out.byChannel[ch].push(row);
      out.emitted++;
    }
    /* A sidecar with no rule line cannot be compared against anything; an EMPTY one that DOES carry
       its rule is a real observation at that rule — the writer looked and emitted nothing. Those are
       different facts and the flag keeps them apart. */
    /* ∅ TEXT THAT IS NOT A RUNS FILE IS NOT A RUNS FILE WITH NO RUNS (Tern #26958). With no rule line,
       no column header, no final line and no data row, nothing in the text came from the writer: a web
       page or a damaged file says nothing about the signal. It gets its own reason, because "empty" is
       false for it. One of the four is enough to read the file, so a bad row beside a header keeps
       the good rows. The twin in `ppgdex-dsp.js` has the same rule. */
    if (!out.params && !out.sawHeader && out.runsDetected == null && out.examined == null && !out.rows.length) return { err: 'sidecar-unreadable' };
    /* ∅ A BAD ROW IS A RUN THAT NOBODY CAN READ (Tern #27024). When each data row is bad, "zero runs" has
       no support, so the answer is a refusal under the name ECGDex gives this state. The key exists on
       this road only. One good row is enough to keep the file, with the flag. */
    if (out.malformed && !out.rows.length) out.err = 'runs-rows-unplaced';
    out.comparable = out.minRun != null;
    return out;
  }

  /* SIDECAR SPANS ARE SAMPLE INDICES; THE TREND WORKS IN TIME — and the two index DIFFERENT
     populations, which is why this mapping is a function and not an array lookup. The writer's
     `first_index` counts the data rows it WROTE; `parsePPG2W`'s array index counts the rows it KEPT,
     and it drops a row with an unparseable stamp or a non-finite channel. Using one as the other is
     the same-name-two-populations error, silently off by however many rows were dropped.
     So the span is resolved against the SOURCE data-row index recorded on each kept row, and a span
     that lands entirely on dropped rows has NO time — it is COUNTED (`spansUnmapped`), never
     discarded, because a span we cannot place is exactly the absence §∅ forbids rounding to zero. */
  function _ppg2wBlankSpans(rows, runs) {
    if (!runs || !runs.rows.length) return { spans: [], unmapped: 0 };
    var bySrc = /** @type {any} */ ({});
    for (var i = 0; i < rows.length; i++) bySrc[rows[i].src] = i;
    var lastSrc = rows.length ? rows[rows.length - 1].src : -1;
    var spans = /** @type {any[]} */ ([]),
      unmapped = 0;
    for (var r = 0; r < runs.rows.length; r++) {
      var row = runs.rows[r];
      var lo = null,
        hi = null;
      /* Walk OUTWARD from the span's own bounds to the nearest kept row on each side, so a span whose
         first or last sample was dropped still bounds the right stretch of time. */
      for (var k = row.first; k <= row.first + row.n - 1 && k <= lastSrc; k++) {
        if (bySrc[k] != null) {
          if (lo === null) lo = bySrc[k];
          hi = bySrc[k];
        }
      }
      if (lo === null) {
        unmapped++;
        continue;
      }
      spans.push({ stream: row.stream, value: row.value, n: row.n, first: row.first, tMs0: rows[lo].tMs, tMs1: rows[hi].tMs });
    }
    return { spans: spans, unmapped: unmapped };
  }

  /** Parse the capture host's `_PPG2W.txt` (Phone timestamp;sensor ns;channel 0;channel 1;motion).
   *  Strict Clock Contract: the ISO phone stamp via the local parseTimestamp; no fabricated dates.
   *  Returns { t0Ms, rows:[{tMs, ch0, ch1, motion, src}], runs, blankSpans, spansUnmapped } or
   *  { rows: [] } when nothing parses.
   *
   *  `opts.runsText` (LAST and OPTIONAL — an absent sidecar leaves every other field byte-identical)
   *  is the `…_PPG2WRUNS.txt` companion. Its spans are mapped to time here, where the source
   *  data-row index is still known, and `spo2WaveformTrend` REFUSES any bin whose window meets one. */
  function parsePPG2W(text, opts) {
    var rows = [];
    var lines = String(text || '').split(/\r?\n/);
    /* `src` counts DATA rows as the writer numbered them — every non-header line, whether or not this
       parser keeps it. It is the join key to the sidecar's `first_index`, so it must NOT skip a row
       the parser rejects; incrementing it only on kept rows is precisely the off-by-N the span mapper
       above exists to avoid. */
    var src = -1;
    for (var i = 0; i < lines.length; i++) {
      var ln = lines[i];
      if (!ln || ln.charCodeAt(0) === 0x50 /* 'P'hone header */) continue;
      src++;
      var p = ln.split(';');
      if (p.length < 5) continue;
      var ts = parseTimestamp(p[0]);
      if (!ts) continue;
      var a = +p[2],
        b = +p[3],
        /* ∅ AN UNREADABLE MOTION CELL IS NOT STILLNESS. `+''` is 0 and the old `isFinite(mo) ? mo : 0`
           answered 0 for the rest, so a row whose motion nothing stated read "the finger did not move".
           Only a written number is a reading, the rule `parseCSV` already applies to this channel
           (Muse hunt U-12). No consumer reads the field today, so no published value moves. */
        mo = p[4].trim() === '' ? NaN : +p[4];
      /* ∅ AN EMPTY CHANNEL CELL IS NOT A SAMPLE OF 0 (Tern #26958). `+''` is 0, and 0 is a legal
         reading, so the row must state it. `src` already counted the row, so the sidecar join holds. */
      if (p[2].trim() === '' || p[3].trim() === '') continue;
      if (!isFinite(a) || !isFinite(b)) continue;
      rows.push({ tMs: ts.tMs, ch0: a, ch1: b, motion: isFinite(mo) ? mo : null, src: src });
    }
    var runsParsed = _parsePinnedRuns(opts && opts.runsText);
    /* ∅ A PRESENT sidecar that is empty, unreadable or without one good row maps no span, so it takes the no-sidecar road and
       names itself. */
    var runsEmptyReason = runsParsed && runsParsed.err ? runsParsed.err : null;
    var runs = runsEmptyReason ? null : runsParsed;
    var mapped = _ppg2wBlankSpans(rows, runs);
    var out = {
      t0Ms: rows.length ? rows[0].tMs : null,
      rows: rows,
      runs: runs,
      blankSpans: mapped.spans,
      spansUnmapped: mapped.unmapped
    };
    /* The key exists only on this road, so a night with a sidecar or with none is byte-identical. */
    if (runsEmptyReason)
      /** @type {any} */ (out).runsAbsentReason =
        runsEmptyReason === 'sidecar-unreadable'
          ? 'pinned-runs sidecar present, and it could not be read (sidecar-unreadable) — no rule line, no column header, no final line and no data row: validity ABSENT, never zero runs'
          : runsEmptyReason === 'runs-rows-unplaced'
            ? 'pinned-runs sidecar present, and none of its rows could be read (runs-rows-unplaced) — each data row is malformed, and a bad row is a run that nobody can read: validity ABSENT, never zero runs'
            : 'pinned-runs sidecar present and empty (' +
              runsEmptyReason +
              ') — the header is stamped on open, so 0 bytes is a capture that stopped before the first flush: validity ABSENT, never zero runs';
    return out;
  }

  /** Per-buffer {ac, dc}: linear-detrended RMS + |mean|. RMS (not peak-to-peak) won the 2026-08-20
   *  brute-force sweep — 1344 estimator/model configs over all 49 corpus sessions; the winning config
   *  (RMS AC · 60 s mean bins · +10 s firmware lag) holds LOO held-out pooled r 0.659, per-session
   *  median r 0.723, 28/28 positive, RMSE 0.56 %. PURE. */
  function _w2AcDc(vals) {
    var n = vals.length;
    var m = 0;
    for (var i = 0; i < n; i++) m += vals[i];
    m /= n;
    var mx = (n - 1) / 2,
      sxx = 0,
      sxy = 0;
    for (i = 0; i < n; i++) {
      sxx += (i - mx) * (i - mx);
      sxy += (i - mx) * (vals[i] - m);
    }
    var sl = sxx > 0 ? sxy / sxx : 0;
    var ss = 0,
      cnt = 0;
    for (i = 2; i < n - 2; i++) {
      var v = vals[i] - m - sl * (i - mx);
      ss += v * v;
      cnt++;
    }
    return { ac: cnt ? Math.sqrt(ss / cnt) : 0, dc: Math.abs(m) };
  }

  /** The trend: buffer-split (re-anchor jumps), per-buffer R = (AC/DC)₀/(AC/DC)₁, 60 s MEAN bins,
   *  device series read at +10 s lag (the firmware's own averaging delay — its 1 Hz output lags the
   *  waveform that produced it; sweep-measured, peak of the lag marginal), per-session OLS
   *  self-calibration SpO₂ ≈ a + b·R against the co-recorded device series, and the calibrated
   *  waveform trend + summary. The three knobs (RMS AC · 60 s mean · +10 s lag) are the winners of
   *  the 2026-08-20 brute-force sweep (1344 configs, 49 sessions, LOO-validated — see the brief's
   *  full-corpus re-fit block); 60 s bins are the single biggest lever (marginal median r 0.368 at
   *  5 s → 0.585 at 60 s). REFUSES (usable:false + reason) rather than guessing:
   *  no device series → 'no co-recorded device SpO₂ (self-calibration impossible)';
   *  < 40 usable bins → 'too little paired data'; |r| < 0.3 → 'ratio does not track this session'.
   *  The r floor is the honesty gate — an uncalibratable session must not render a trend. */
  /** The longest run `spo2WaveformTrend` reads as one reply, and the piece size it cuts a longer run
   *  into. See the comment at their use. */
  var W2_RUN_MAX = 150,
    W2_PIECE = 100;
  function spo2WaveformTrend(rec, spo2Rows, opts) {
    opts = opts || {};
    var binS = opts.binS || 60;
    var lagS = opts.lagS != null ? opts.lagS : 10;
    /** @type {{usable:boolean, reason:(string|null), bins:any[], calib:(any|null), summary:(any|null), trend?:any[], oneHz?:any[], compare?:(any|null), refusedBins?:any[], spansUnmapped?:number}} */
    var out = { usable: false, reason: null, bins: [], calib: null, summary: null };
    if (!rec || !rec.rows || rec.rows.length < 5000) {
      out.reason = 'no usable ppg2w stream (need ≥5000 samples)';
      return out;
    }
    if (!spo2Rows || !spo2Rows.length) {
      out.reason = 'no co-recorded device SpO₂ (self-calibration impossible)';
      return out;
    }
    var sp = {};
    for (var i = 0; i < spo2Rows.length; i++) sp[Math.floor(spo2Rows[i].tMs / 1000)] = spo2Rows[i].spo2;
    // buffer split at re-anchor jumps (|Δ − modal| ≥ 3 ms)
    var rows = rec.rows,
      d = [],
      hist = {};
    for (i = 1; i < rows.length; i++) {
      var dd = Math.round(rows[i].tMs - rows[i - 1].tMs);
      d.push(dd);
      hist[dd] = (hist[dd] || 0) + 1;
    }
    var modal = null,
      best = -1;
    for (var k in hist)
      if (hist[k] > best) {
        best = hist[k];
        modal = +k;
      }
    if (modal == null) {
      out.reason = 'no cadence';
      return out;
    }
    var pts = [],
      s0 = 0;
    var flush = function (b) {
      if (b.length < 90) return;
      var A = _w2AcDc(
        b.map(function (r) {
          return r.ch0;
        })
      );
      var B = _w2AcDc(
        b.map(function (r) {
          return r.ch1;
        })
      );
      if (A.dc < 1 || B.dc < 1 || A.ac <= 0 || B.ac <= 0) return;
      var R = A.ac / A.dc / (B.ac / B.dc);
      var tm = b[(b.length / 2) | 0].tMs;
      var sec = Math.floor(tm / 1000) + lagS;
      var s = sp[sec] != null ? sp[sec] : sp[sec - 1] != null ? sp[sec - 1] : sp[sec + 1];
      if (s != null && isFinite(R) && R > 0) pts.push({ tMs: tm, R: R, s: s });
    };
    /* ONE BUFFER IS ONE REPLY, ABOUT 100 ROWS — and a run longer than 150 rows holds more than one.
       Until 2026-12-21 the capture-host back-timed every `cmd 0x05` reply over a fixed 1 s, so the stamps
       stepped back at every reply and the split above found each reply. Since then every row of a
       reply takes the reply's arrival (work thread of the fleet board, entry 18267): the modal step is
       0, and the split finds each reply at the jump after a run of equal stamps. For one day the
       capture-host spread a reply over the time since the previous reply, and at whole milliseconds
       that form leaves no step to split at. A run longer than `W2_RUN_MAX` rows is therefore cut into
       `W2_PIECE`-row pieces. The archive measured the sizes on 678 files from August to December: a
       reply holds 99 to 102 rows at the median, and 0.002 % to 0.3 % of the old buffers ran past 150
       rows, each one two or four replies that a forward step of about one mode joined. Those pieces are
       one reply again; every other old buffer is unchanged. A remainder under 90 rows is dropped by
       `flush`, as a short reply always was. */
    var flushRun = function (b) {
      if (b.length <= W2_RUN_MAX) return flush(b);
      for (var c = 0; c < b.length; c += W2_PIECE) flush(b.slice(c, c + W2_PIECE));
    };
    for (i = 0; i < d.length; i++) {
      if (Math.abs(d[i] - modal) >= 3) {
        flushRun(rows.slice(s0, i + 1));
        s0 = i + 1;
      }
    }
    flushRun(rows.slice(s0));
    // 60 s MEAN bins (sweep winner — mean beats median at every bin width, marginal 0.549 vs 0.482)
    var bins = {},
      kk;
    var med = function (a) {
      var s2 = a.slice().sort(function (x, y) {
        return x - y;
      });
      return s2.length ? s2[s2.length >> 1] : null;
    };
    // only ever called behind the ≥8-points-per-bin guard, so a.length > 0 by construction
    var avg = function (a) {
      var t2 = 0;
      for (var j = 0; j < a.length; j++) t2 += a[j];
      return t2 / a.length;
    };
    for (i = 0; i < pts.length; i++) {
      kk = Math.floor(pts[i].tMs / (binS * 1000));
      if (!bins[kk]) bins[kk] = { R: [], s: [], t: [] };
      bins[kk].R.push(pts[i].R);
      bins[kk].s.push(pts[i].s);
      bins[kk].t.push(pts[i].tMs);
    }
    /* ── §∅ · A RECORDED BLANKING RUN REFUSES THE BIN IT MEETS ──────────────────────────────────
       The owner ruling of 2026-09-17: a DISCONTINUITY refuses, reduced COVERAGE annotates. A
       `_PPG2WRUNS` row is a stretch the live writer saw frozen at one value, so a bin whose window
       intersects it does not describe one continuous stretch of signal — and R = (AC/DC)₀/(AC/DC)₁
       over a frozen window has AC ≈ 0 on both channels, which is a ratio of two nothings. It is
       computable, it is finite, and it carries no information: the exact shape §∅ records for
       `ppiConf` reading [1,1,1,…] across an 86-second clock seam.
       Refused bins are EXCLUDED from the fit (a meaningless R must not calibrate the rest of the
       night) and REPORTED, never dropped silently. Without a sidecar `blankSpans` is empty and this
       loop is a no-op, which is what keeps the no-sidecar export byte-identical. */
    var _blank = (rec && rec.blankSpans) || [];
    /* 🔴 THE REFUSED SET IS DERIVED FROM THE SPANS, NOT FROM THE BINS THAT HAPPEN TO EXIST — and the
       first draft of this had it the other way round, which measured as a silent hole.
       A bin inside a frozen stretch contributes NO points at all: `flush` rejects a buffer with
       `A.ac <= 0`, and a constant window has exactly that, so `bins[kk]` is never created. Iterating
       the bins therefore refuses only the bin that STRADDLES the edge of the run and reports nothing
       for the fully-frozen middle — the absence stays invisible, which is the one outcome §∅ forbids.
       Measured on a planted 60 s run: 1 bin refused where 2 windows were affected.
       So: walk the spans, mark every bin window each one touches, and report all of them. A marked bin
       with no points is still named — with its `binStartMs`, which is a fact, and `tMs: null`, because
       the median of no samples does not exist and must not be interpolated from the bin bounds. */
    var _refusedBy = Object.create(null);
    for (var _bi = 0; _bi < _blank.length; _bi++) {
      var _k0 = Math.floor(_blank[_bi].tMs0 / (binS * 1000));
      var _k1 = Math.floor(_blank[_bi].tMs1 / (binS * 1000));
      /* Every bin from the span's first to its last, inclusive — intersecting, not containing. A 0.6 s
         run inside one 60 s bin refuses that bin; a 60 s run straddling a boundary refuses two. A
         containment test would let every short run through, which is every run §∅ actually recorded. */
      for (var _kx = _k0; _kx <= _k1; _kx++) if (!_refusedBy[_kx]) _refusedBy[_kx] = _blank[_bi];
    }
    var B2 = [],
      refused = [];
    for (kk in bins) {
      if (_refusedBy[kk]) continue; // reported below, from the span side, points or not
      if (bins[kk].R.length < 8) continue;
      B2.push({ tMs: med(bins[kk].t), R: avg(bins[kk].R), s: avg(bins[kk].s) });
    }
    for (var _rk in _refusedBy) {
      var _hit = _refusedBy[_rk];
      refused.push({
        binStartMs: +_rk * binS * 1000,
        tMs: bins[_rk] ? med(bins[_rk].t) : null,
        points: bins[_rk] ? bins[_rk].R.length : 0,
        spo2w: null,
        reason: 'blanking-run',
        value: _hit.value,
        n: _hit.n,
        stream: _hit.stream
      });
    }
    B2.sort(function (a, b) {
      return a.tMs - b.tMs;
    });
    refused.sort(function (a, b) {
      return a.binStartMs - b.binStartMs; // `tMs` is null for a bin with no points, so it cannot be the key
    });
    out.refusedBins = refused;
    out.spansUnmapped = (rec && rec.spansUnmapped) || 0;
    if (B2.length < 40) {
      /* NAME THE REAL STATE. "too little paired data" is true of the count and wrong about the CAUSE
         once blanking is what removed the bins — §∅'s own rule against a borrowed reason that happens
         to fire. A reader told the night was short will look for a short recording. */
      out.reason = refused.length
        ? 'too little paired data outside recorded blanking (' + B2.length + ' usable bins, need ≥40; ' + refused.length + ' refused as blanking-run)'
        : 'too little paired data (' + B2.length + ' bins, need ≥40)';
      return out;
    }
    // OLS self-calibration SpO₂ = a + b·R, and its r
    var n = B2.length,
      mR = 0,
      mS = 0;
    for (i = 0; i < n; i++) {
      mR += B2[i].R;
      mS += B2[i].s;
    }
    mR /= n;
    mS /= n;
    var sRR = 0,
      sSS = 0,
      sRS = 0;
    for (i = 0; i < n; i++) {
      var dr = B2[i].R - mR,
        ds = B2[i].s - mS;
      sRR += dr * dr;
      sSS += ds * ds;
      sRS += dr * ds;
    }
    if (!(sRR > 0) || !(sSS > 0)) {
      out.reason = 'zero variance — nothing to calibrate against';
      return out;
    }
    var r = sRS / Math.sqrt(sRR * sSS);
    if (!(r >= 0.3)) {
      out.reason = 'ratio does not track this session (r=' + r.toFixed(2) + ' < 0.3) — trend refused';
      return out;
    }
    var b1 = sRS / sRR,
      a1 = mS - b1 * mR;
    var trend = B2.map(function (bb) {
      var w = a1 + b1 * bb.R;
      return { tMs: bb.tMs, spo2w: Math.max(60, Math.min(100, w)), dev: bb.s };
    });
    var ws = trend.map(function (t) {
      return t.spo2w;
    });
    out.usable = true;
    out.bins = B2;
    out.calib = { a: a1, b: b1, r: r, n: n };
    out.trend = trend;
    out.summary = {
      medianSpo2w: med(ws),
      minSpo2w: Math.min.apply(null, ws),
      pctBelow90:
        Math.round(
          (ws.filter(function (w) {
            return w < 90;
          }).length /
            ws.length) *
            1000
        ) / 10,
      trackR: Math.round(r * 1000) / 1000,
      bins: n,
      /* The DENOMINATOR of the refusal, beside the value — a trend drawn over 41 of 480 bins is a
         different claim from one drawn over 480, and only these two numbers distinguish them. Both
         are 0 when no sidecar was ingested. */
      binsRefusedBlanking: refused.length,
      spansUnmapped: out.spansUnmapped
    };
    /* ── 1 Hz SIGNAL + FIRMWARE COMPARATOR (owner-ordered 2026-08-20) ──────────────────────────────
       ECGDex's alignFirmwareRR pattern transposed to SpO₂: the device's own 1 Hz output is compared
       second-by-second against a waveform-derived 1 Hz signal, and the DECAY STRUCTURE is reported,
       never averaged over — a comparison whose agreement silently degrades produces a number rather
       than an error, which is the failure mode this suite keeps paying for (ECGDex measured a night
       flat at ~2.3 ms for five deciles then climbing to 30 ms while every whole-record summary stayed
       green). Direct transpositions: the per-decile |error| fan replaces the per-decile |ΔRR| fan; the
       baseline is the BEST decile (not the first — a bad start must not become the yardstick); the
       tolerance is the looser of 3× best and the DEVICE'S 1 % DISPLAY QUANTUM, which plays exactly the
       role ECGDex gives one ECG sample period — a disagreement below the output's own resolution is
       not a detectable disagreement at all.
       ⚠️ The whole-record BIAS is ~0 BY CONSTRUCTION (the OLS self-calibration zeroes the mean
       residual over its bins), so bias is reported for honesty but carries no information — the fan,
       the worst window, and the longest within-tolerance run are the content. */
    var oneHzHalf = Math.floor(binS / 2);
    var secAgg = {};
    for (i = 0; i < pts.length; i++) {
      var sc = Math.floor(pts[i].tMs / 1000);
      if (!secAgg[sc]) secAgg[sc] = { sum: 0, n: 0 };
      secAgg[sc].sum += pts[i].R;
      secAgg[sc].n++;
    }
    var secKeys = Object.keys(secAgg)
      .map(Number)
      .sort(function (x, y) {
        return x - y;
      });
    var firstSec = secKeys[0];
    var span = secKeys[secKeys.length - 1] - firstSec + 1;
    var series = [];
    if (span > 0 && span < 48 * 3600) {
      var pSum = new Float64Array(span + 1);
      var pN = new Float64Array(span + 1);
      for (i = 0; i < span; i++) {
        var ag = secAgg[firstSec + i];
        pSum[i + 1] = pSum[i] + (ag ? ag.sum : 0);
        pN[i + 1] = pN[i] + (ag ? ag.n : 0);
      }
      for (i = 0; i < span; i++) {
        var loW = Math.max(0, i - oneHzHalf);
        var hiW = Math.min(span, i + oneHzHalf + 1);
        var nW = pN[hiW] - pN[loW];
        if (nW < 8) continue; // a second whose window holds under 8 buffers renders nothing — §2.6
        var wv = a1 + (b1 * (pSum[hiW] - pSum[loW])) / nW;
        series.push({ sec: firstSec + i, spo2w: Math.max(60, Math.min(100, wv)) });
      }
    }
    out.oneHz = series;
    /* Pair each 1 Hz second with the device value at the same +lag the calibration used — with the
       device side put through the SAME 60 s centered mean as the waveform side. ECGDex's
       corrected-vs-corrected rule: both sides at one bandwidth, or a fast real transient (a desat!)
       reads as estimator disagreement when it is only a bandwidth mismatch. */
    var dSecs = Object.keys(sp)
      .map(Number)
      .sort(function (x, y) {
        return x - y;
      });
    var dFirst = dSecs.length ? dSecs[0] : 0;
    var dSpan = dSecs.length ? dSecs[dSecs.length - 1] - dFirst + 1 : 0;
    var devAt = function (sec2) {
      return sp[sec2] != null ? sp[sec2] : sp[sec2 - 1] != null ? sp[sec2 - 1] : sp[sec2 + 1];
    };
    var devSmooth = devAt; // fallback: raw lookup when the span is degenerate
    if (dSpan > 0 && dSpan < 48 * 3600) {
      var dpSum = new Float64Array(dSpan + 1);
      var dpN = new Float64Array(dSpan + 1);
      for (i = 0; i < dSpan; i++) {
        var dvv = sp[dFirst + i];
        dpSum[i + 1] = dpSum[i] + (dvv != null ? dvv : 0);
        dpN[i + 1] = dpN[i] + (dvv != null ? 1 : 0);
      }
      devSmooth = function (sec2) {
        var lo2 = Math.max(0, sec2 - dFirst - oneHzHalf);
        var hi2 = Math.min(dSpan, sec2 - dFirst + oneHzHalf + 1);
        if (hi2 <= lo2) return null;
        var nn2 = dpN[hi2] - dpN[lo2];
        // require the device window at least half-populated — a sparse window is not the same signal
        return nn2 >= (hi2 - lo2) / 2 ? (dpSum[hi2] - dpSum[lo2]) / nn2 : null;
      };
    }
    var pairs = [];
    for (i = 0; i < series.length; i++) {
      var dv = devSmooth(series[i].sec + lagS);
      if (dv != null) pairs.push({ w: series[i].spo2w, d: dv });
    }
    out.compare = null;
    if (pairs.length >= 300) {
      // 300 paired seconds = 5 min, mirroring ECGDex's RR_ALIGN_MIN_PAIRS floor
      var sumE = 0;
      var sumAbs = 0;
      var sumSq = 0;
      var w1 = 0;
      var w2c = 0;
      for (i = 0; i < pairs.length; i++) {
        var e = pairs[i].w - pairs[i].d;
        sumE += e;
        sumAbs += Math.abs(e);
        sumSq += e * e;
        if (Math.abs(e) <= 1) w1++;
        if (Math.abs(e) <= 2) w2c++;
      }
      var mW = 0;
      var mD = 0;
      for (i = 0; i < pairs.length; i++) {
        mW += pairs[i].w;
        mD += pairs[i].d;
      }
      mW /= pairs.length;
      mD /= pairs.length;
      var sWW = 0;
      var sDD = 0;
      var sWD = 0;
      for (i = 0; i < pairs.length; i++) {
        sWW += (pairs[i].w - mW) * (pairs[i].w - mW);
        sDD += (pairs[i].d - mD) * (pairs[i].d - mD);
        sWD += (pairs[i].w - mW) * (pairs[i].d - mD);
      }
      var rHz = sWW > 0 && sDD > 0 ? sWD / Math.sqrt(sWW * sDD) : null;
      // per-decile median |error| — the fan a single median hides
      var W = 10;
      var stepW = Math.floor(pairs.length / W);
      var byWindow = [];
      for (var kd = 0; kd < W; kd++) {
        var errs = [];
        for (i = kd * stepW; i < (kd + 1) * stepW && i < pairs.length; i++) errs.push(Math.abs(pairs[i].w - pairs[i].d));
        if (!errs.length) {
          byWindow.push(null);
          continue;
        }
        errs.sort(function (x, y) {
          return x - y;
        });
        byWindow.push(Math.round(errs[errs.length >> 1] * 100) / 100);
      }
      var seenW = byWindow.filter(function (v) {
        return v != null;
      });
      var bestW = seenW.length ? Math.min.apply(null, seenW) : null;
      var worstW = seenW.length ? Math.max.apply(null, seenW) : null;
      // tolerance: looser of 3× best and the device's 1 % display quantum (the "one sample" floor)
      var tol = bestW != null ? Math.max(3 * bestW, 1.0) : Infinity;
      var nonUniform = bestW != null && worstW != null && worstW > tol;
      // longest contiguous within-tolerance run of deciles — where the match holds, not just how long
      var runFrom = -1;
      var runTo = -1;
      var bestLen = 0;
      var curFrom = -1;
      for (var kk2 = 0; kk2 <= byWindow.length; kk2++) {
        var wv2 = kk2 < byWindow.length ? byWindow[kk2] : null;
        if (wv2 != null && wv2 <= tol) {
          if (curFrom < 0) curFrom = kk2;
        } else {
          if (curFrom >= 0 && kk2 - curFrom > bestLen) {
            bestLen = kk2 - curFrom;
            runFrom = curFrom;
            runTo = kk2 - 1;
          }
          curFrom = -1;
        }
      }
      out.compare = {
        n: pairs.length,
        bias: Math.round((sumE / pairs.length) * 1000) / 1000,
        mae: Math.round((sumAbs / pairs.length) * 100) / 100,
        rmse: Math.round(Math.sqrt(sumSq / pairs.length) * 100) / 100,
        r: rHz != null ? Math.round(rHz * 1000) / 1000 : null,
        within1Pct: Math.round((w1 / pairs.length) * 1000) / 10,
        within2Pct: Math.round((w2c / pairs.length) * 1000) / 10,
        byWindow: byWindow,
        best: bestW,
        worst: worstW,
        tol: Math.round(tol * 100) / 100,
        nonUniform: nonUniform,
        runFrom: runFrom,
        runTo: runTo
      };
    }
    return out;
  }

  // ── public namespace (always) ──
  root.OxyDex = OxyDex;

  // ── app back-compat: re-export the bare DSP globals UNLESS co-loaded namespaced ──
  // ESM-MIGRATION Phase 4: the bare-helper surface, exposed ON the namespace so the ESM UI
  // modules destructure it explicitly (const { … } = window.OxyDex._bare) instead of depending
  // on the bare-global spray below — which now serves ONLY the non-namespaced classic realms
  // (the test suite + the six workers, a deliberate test-access surface, not debt).
  var BARE = {
    desatHasTwoSides,
    CFG,
    APP_VERSION,
    _fi,
    ua,
    isO2RingBin,
    _o2p2,
    tzOffset,
    _ckNumEpoch,
    _ckZoneMin,
    _ckDMY,
    parseTimestamp,
    _o2DateAnchorMs,
    _o2BinStartMs,
    _o2BinAnchor,
    _o2SplitSessions,
    decodeO2RingBinToCSV,
    handleFiles,
    readFile,
    parseCSV,
    parseTime,
    cleanArtifactHR,
    nullDoubledPulse,
    trimSensorWarmup,
    filterArtifactSpikes,
    computeCT94,
    computeDesatSlopes,
    computePBmetrics,
    computeSleepArch,
    computeODI1,
    computeMOS,
    computeAHIestimates,
    computeLapatA2a,
    computeNightExtras,
    computeRollingMetrics,
    computePatternScores,
    computeDFA,
    computeSpO2FFT,
    computeHREntropy,
    computeSympSurge,
    computeCircadianHR,
    computeSpO2Entropy,
    computeHypoxicLoad,
    computeRecoveryIndex,
    computeBreathingIrregularity,
    computeOxyCrash,
    computeHRNoctDip,
    computeDesatAsymmetry,
    computeSmartSummary,
    buildImpression,
    processNight,
    computeStats,
    computeTIndex,
    computeHRV,
    detectDesatEvents,
    detectDesatEventsGated,
    detectODI,
    detectSpikes,
    detectPeriodicity,
    parseTimeStr,
    detectOscillations,
    detectSpO2Periodicity, // OXYDEX-PB-DETECTOR §2 — SpO2 periodicity. NOT detectPeriodicity above, which is the HR-SPIKE detector (line ~3239) and is a different measurement on different input
    _flagSev,
    buildFlags,
    computeHypoxicBurden,
    computeMotionProfile,
    _motionColumnStuck,
    _spo2RunCensus,
    computeSleepStabilityScore,
    SELFGATE,
    selfGateDesat,
    computeDesaturationProfile,
    computeHRProfile,
    computeMotionSleep,
    computeCrossSignal,
    computeSpO2Advanced,
    computeHRAdvanced,
    computeComposite,
    linReg,
    computeGatedNadir,
    computeSpO2Drift,
    computeODI2,
    computeODIMeanBaseline,
    computeSpO2Overshoot,
    computeSpO2Autocorr,
    computeHRFreqBands,
    computeRespRateProxy,
    computeHRAsymmetry,
    computeHRQuartileTrend,
    computeSpO2HRLag,
    computeSpikeDecay,
    computeSpikeUndershoot,
    computeSpikeRiseRate,
    computeDataGaps,
    computeHRFlatlines,
    computeSpO2Ceiling,
    computeODRI,
    computeSpO2Percentiles,
    spo2PercentilesReason,
    computeSpO2Shape,
    computeHRCV,
    computeHypoxicDose,
    computeT88T85,
    computeLCSP,
    computePoincareSD,
    computeO2HREfficiency,
    computeConditionalSpO2,
    computeNadirTrend,
    computeIEI,
    computeRecoverySlopeCV,
    computeHRNadirTime,
    computeSpO2NadirTime,
    computeRMSSDarc,
    computeSpike50PctRecovery,
    computeSleepStageProxy,
    computeSleepWake,
    computeVO2maxEstimate,
    oxyLimitVo2,
    oxyLimitKarv,
    OXY_LIMIT_PATHS,
    oxyWithout,
    oxyProfileLimitBlock,
    oxySummaryWithout,
    oxyHrMaxOf,
    oxyVo2Label,
    computeKarvonenZones,
    computeSBII,
    computePRED3p,
    computeDesSev,
    computeCTprecise,
    oxyCadenceRefusal,
    parseJSONL,
    avg,
    stdDev,
    fmtDate,
    fmtTime,
    fmtTimeFull,
    pad,
    shortDate,
    oxyBuildNightElement,
    oxyBuildGangliorEvents,
    oxyDesatConf,
    oxyPBConf,
    oxyLoadOwnExport,
    oxyScrubExport,
    _oxyEnsureRows,
    _oxyRowsFromInput,
    oxyComputeNight,
    oxyComputeRefusal,
    // Exposed so the SpO2 series can be gated directly. Nothing else consumes it — the export path
    // reaches it through processNight — but a field that ships ungated is a field nobody is defending.
    oxyBuildSpo2Series,
    // FINISHED-WORK-IMPROVEMENTS §A 2a — pure surface for the ring-clock sidecar contract tests.
    parseRingClockLog,
    _attachRtcVerification: _o2AttachRtcVerification,
    _attachAcqEvidence: _o2AttachAcqEvidence
  };
  OxyDex._bare = BARE;
  // DSP→UI hook injection (FOLLOWUPS-II item 3): the co-loaded UI modules register their
  // setStatus/setProgress/renderAll/showError/upVO2category here; headless callers never register,
  // so the no-op/null defaults hold and the export is byte-identical.
  OxyDex.setHooks = setHooks;
  OxyDex.getHooks = getHooks;
  // mutable cross-file state, namespace-proxied — the DSP closure owns `allNights`; the app
  // module bridges window.allNights to this on its own page (the guarded window proxy below
  // keeps serving the non-namespaced classic realms).
  Object.defineProperty(OxyDex, 'allNights', {
    configurable: true,
    get: function () {
      return allNights;
    },
    set: function (v) {
      allNights = v;
    }
  });
  // ESM-MIGRATION-FOLLOWUPS-II items 1-2: the bare-global back-compat spray was REMOVED. Every realm is
  // now namespaced — the app page sets __DEX_NAMESPACED__ and destructures `OxyDex._bare`, the test
  // runner co-loads namespaced, and cohort-worker sets __DEX_NAMESPACED__ and pulls parseCSV/processNight
  // from `OxyDex._bare` explicitly. Nothing consumes a bare `OxyDex` helper or bare `allNights` any more,
  // so neither the `Object.assign(root, BARE)` spray nor its mutable-state proxy is emitted.
})(/** @type {any} */ (typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : this));

// ESM-MIGRATION (deep-3 fan-out): dsp is now a DUAL-MODE module. The IIFE above still attaches
// window.OxyDex (the external node API + every classic co-load consumer — the orchestrators and
// both test runners, which classic-load this file via tools/build-core.js `classicify`) and, when
// not namespaced, the bare-global back-compat spray (incl. the `allNights` mutable proxy). This
// re-export lets the owned ESM bundle's oxydex-app.js import edge replace tag-order convention.
export const OxyDex = window.OxyDex;
