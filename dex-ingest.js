/*
 * dex-ingest.js — Tepna shared file-ingest classification (pure, headless, UI-free)
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0. See the LICENSE and NOTICE
 * files at the project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * ────────────────────────────────────────────────────────────────────────
 * ONE source for the raw-signal NODES' drop-classification regexes — the pure
 * "which app/stream is this file?" decision that ECGDex and PpgDex both make at
 * the start of loadFiles(). Promoted out of the per-app files (ECG-INGEST-
 * FOLLOWUPS-2026-06-28 §3) so the routing table is a TESTABLE, gate-backed
 * surface instead of two un-exported copies that a regex regression could break
 * silently (the equiv gate exercises compute({text}), never the drop path).
 *
 * This is the app-layer instance of the long-standing AND-FRONTIER ask ("vendor
 * sniffing is buried in nodes / no shared vendor registry"). It is consumed by
 * ecgdex-app.js + ppgdex-app.js (and tested in BOTH runners via env.DexIngest).
 * §1 (ECG-INGEST-FOLLOWUPS-II) folded the HOST layer on too: signal-orchestrate.js
 * pairCompanions now consults DexIngest.deviceKey/foreignVendor (its own local
 * copies deleted), so the device-id + foreign-vendor rules are ONE source across
 * the app AND host ingest paths (the deferred AND-FRONTIER (b), now landed). This
 * adds a load-order edge: dex-ingest.js is co-loaded BEFORE signal-orchestrate.js
 * in all four hosts (Data Unifier · OverDex · Dex-Test-Suite · tests/run-tests.mjs).
 * signal-orchestrate keeps its OWN streamKind/fnameStampMs (a generic name→kind +
 * a loose any-name stamp parse — no DexIngest equivalent).
 *
 * Clock Contract: stampMs() returns UTC-normalized FLOATING wall-clock ms
 * (Date.UTC of the structured Polar Sensor Logger stamp), never a real instant.
 * ──────────────────────────────────────────────────────────────────────── */
(function (root) {
  'use strict';

  // Device identity from a Polar Sensor Logger name "Polar_<MODEL>_<ID>_<YYYYMMDD>_<HHMMSS>_<KIND>"
  // → "POLAR_H10_AAAAAAAA". null for non-Polar / unstamped names (bare waveform, O2Ring CSV).
  // TWO stamp shapes are accepted (ENGINE-VERIFICATION-FINDINGS §1.2):
  //   …_YYYYMMDD_HHMMSS_KIND  — real Polar Sensor Logger (the committed corpus)
  //   …_YYYYMMDDHHMMSS_KIND   — capture-host/writers.py (contiguous, no separator)
  // Before this, the contiguous form returned null, so `hasDev` went false, `anchor` went null,
  // and planIngest's whole device-eligibility block was skipped — a Verity ACC became a legal
  // companion for an H10 ECG on every Vigil-captured night. Fix is app-side ON PURPOSE: the
  // parsers must keep reading the genuine PSL corpus either way, so widen rather than switch.
  function deviceKey(name) {
    var m = String(name == null ? '' : name).match(/^(POLAR_[A-Z0-9]+_[A-Z0-9]+)_(?:\d{8}_\d{6}|\d{14})/i);
    return m ? m[1].toUpperCase() : null;
  }

  // Floating wall-clock ms (Clock Contract) from the structured stamp …_YYYYMMDD[_]HHMMSS_<KIND>,
  // ANCHORED after the device id so an 8-digit device serial can't be misread as a date (the
  // unanchored variant in signal-orchestrate.js did exactly that — §1.1). The separator is
  // OPTIONAL so both the PSL and capture-host shapes resolve; anchoring is what keeps a 14-digit
  // device id from being eaten as a stamp, so it must survive the widening. null = none.
  // Clock Contract §2.7 — the components are DIGITS, never a calendar, so `Date.UTC` over them
  // SILENTLY ROLLS an out-of-range one onto a plausible wrong instant instead of refusing. Measured
  // here before the guard: `…_20261332_999999_…` landed on 2027-02-05, `…_20260230_…` on 2026-03-02,
  // `…_99999999_999999_…` on year 10007 — a fabricated capture date, read off a filename, with nothing
  // flagged. `stampMs` feeds the device-session dedupe key and `pickNearestByStamp`, so a rolled
  // instant mis-plans an ingest rather than dropping one file.
  //
  // `clock.js` already owns this: `_ckMk` round-trips the date and bounds the time, and `fileStamp`
  // adds the plausible-year window. THIS FILE CANNOT CALL EITHER — `dex-ingest.js` rides PpgDex, which
  // carries no `clock.js`, so `DexClock` is undefined there and a delegation would throw at module
  // evaluation (CLAUDE.md §👥.3). So the rules live here a second time, and the suite pins the two
  // copies against each other over the names this regex accepts, which is what stops the copy drifting.
  // The ONE legitimate overflow is ISO end-of-day `240000` → next-day 00:00; no bare `h > 23` guard.
  var STAMP_MIN_YEAR = 1990, // below this a "stamp" is a serial or an id, not a capture date
    STAMP_MAX_YEAR = 2099;
  function _stampMk(y, mo1, d, h, mi, se) {
    if (y < STAMP_MIN_YEAR || y > STAMP_MAX_YEAR) return null;
    var day0 = Date.UTC(y, mo1 - 1, d),
      dd = new Date(day0);
    if (dd.getUTCFullYear() !== y || dd.getUTCMonth() !== mo1 - 1 || dd.getUTCDate() !== d) return null; // rolled ⇒ invalid
    if (h === 24 && mi === 0 && se === 0) return day0 + 86400000; // ISO end-of-day → next 00:00:00
    if (h > 23 || mi > 59 || se > 59) return null;
    return Date.UTC(y, mo1 - 1, d, h, mi, se);
  }

  function stampMs(name) {
    var m = String(name == null ? '' : name).match(/^POLAR_[A-Z0-9]+_[A-Z0-9]+_(\d{4})(\d{2})(\d{2})_?(\d{2})(\d{2})(\d{2})/i);
    return m ? _stampMk(+m[1], +m[2], +m[3], +m[4], +m[5], +m[6]) : null;
  }

  /* A long recording arrives split: `…_ACC_part01of03.txt`. The KIND of a part is the kind of its whole,
     and `_ACC\b` does not match `_ACC_part01` (an underscore is a word character). Each classifier below
     therefore reads the name WITHOUT the part suffix. Before this, a part of any companion fell through to
     the bare-name default and became a RECORDING, and the true `_ECG` of its session was then set aside as
     its duplicate. The shape is the one `partKey` of each DSP reads; this file cannot call a DSP. */
  function _partKey(name) {
    var m = String(name == null ? '' : name).match(/^(.*)_part(\d+)of(\d+)(\.[^.]*)?$/i);
    return m ? { base: m[1] + (m[4] || ''), part: +m[2], total: +m[3] } : null;
  }
  function _wholeName(name) {
    var k = _partKey(name);
    return k ? k.base : String(name == null ? '' : name);
  }

  // Foreign DEVICE/vendor signal — a different instrument entirely, never an ECG/PPG companion:
  // O2Ring/Wellue/Checkme/Viatom/Oxylink pulse-ox SpO₂ → OxyDex; Abbott Libre / Dexcom CGM → GlucoDex.
  function foreignVendor(name) {
    var u = String(name == null ? '' : name).toUpperCase();
    if (/^O2RING|WELLUE|CHECKME|VIATOM|OXYLINK|_SPO2\b|_SPO2\./.test(u)) return 'spo2';
    if (/^LIBRE|FREESTYLE|^DEXCOM|_CGM\b|_CGM\./.test(u)) return 'cgm';
    /* §6.4 — a competing HR/RR chest strap is FOREIGN, not "a bare non-Polar file". `_isDeviceEligible`
       admits anything whose deviceKey is null on the reasoning that non-Polar meant unstamped; the
       corpus now contains fully-named rival straps, and SignalAdapters.route() already sends the same
       bytes to `coospo-rr`. Two routing layers gave one file two answers; this teaches the ingest layer
       the vendors the adapter registry already knows. */
    if (/^COOSPO|^WAHOO|^GARMIN|^SUUNTO|^MAGENE|^DECATHLON|^SIGMA_/.test(u)) return 'hr-strap';
    return null;
  }

  /* §6.4 — a NON-SIGNAL file must never default into a primary waveform lane. `ecgKind`/`ppgKind`
     end with "anything unrecognised is this node's waveform", which is fail-OPEN: on a real
     capture-host night folder that admitted 40 of 67 "ECG recordings" — the host's own NTP/BLE
     telemetry (`Tepna_*_CLOCK.csv`, `_LINK.csv`), `QC-SUMMARY.json` and `.archived` — each queued as
     a recording and dying later inside analyze(). The bare-name default is still wanted (a
     suffix-less `.dat`/`.txt` waveform legitimately needs it); what is added is an explicit
     set-aside for names that ANNOUNCE they are not signal. */
  function nonSignalName(name) {
    var u = String(name == null ? '' : name).toUpperCase();
    /* `PMDARRIVAL` was ADDED 2026-08-17 and is the same defect this function exists to prevent, one
       generation later: the per-packet arrival sidecar (`*_PMDARRIVAL.csv`) postdates this guard by
       days, so it was never in the set. Measured against the real routers, it returned `ecg` from
       `ecgKind` AND `ppg` from `ppgKind` — admitted as a PRIMARY waveform in both nodes — because it
       matches no companion suffix and falls through to the bare-name default. A real night folder
       carries 7-341 of them (341 on 2026-08-13, 245 on 08-16), so dropping one in queued every
       sidecar as a recording. The `.CSV` extension is deliberately NOT added to the type list below:
       a genuine waveform legitimately arrives as `.csv`, and excluding by extension would set those
       aside too. Name the file that announces itself, not the container. */
    if (/_(CLOCK|LINK|OXYFRAME|PMDARRIVAL|RADIOCLOCK|RTCLOG|QC|SUMMARY|TELEMETRY)\b|_(CLOCK|LINK|OXYFRAME|PMDARRIVAL|RADIOCLOCK|RTCLOG|QC|SUMMARY|TELEMETRY)\./.test(u)) return true;
    /* DEEP-AUDIT-VI F12 — the SAME defect a third time. The alternation above requires a LEADING
       UNDERSCORE, so the capture host's FIXED-NAME sidecars — no device, no stamp, just the name —
       never matched it: on the real 2026-08-30 folder `planIngest` queued `CPAP-INVENTORY.jsonl` and
       `OXYLIFE.csv` as ECG RECORDINGS, and `CLOCKSYNC.csv` (added 2026-09-01) routed ecg+ppg the day it
       landed on disk. Every fixed name capture-host writes into a night folder is listed here, read
       off the writers (`grep -o '"[A-Z-]*\.\(jsonl\|csv\|json\)"' capture-host/*.py`), and `.JSONL`
       joins the container list — a line-delimited ledger is never a waveform. `.CSV` still is NOT. */
    /* 2026-11-02 — the SAME defect a FIFTH time. `STARTS.csv`, `PMDNEG.csv` and `WORN.csv` are fixed-name
       night-folder sidecars, and `README-SIDECARS.txt` is the folder's sidecar key. None was listed, so on
       origin/main 9a9973bb `planIngest` made each one a one-file ECG group and `planIngestPpg` a PPG primary.
       Box census 2026-11-02, night folders holding each: 42 · 41 · 40 · 21. A README is never a waveform. */
    /* 2026-11-02 — the SAME defect a SIXTH time, and this time the list did not find them: a GENERATIVE
       test did (`tests/dex-tests.js`, group "capture-host fixed-name artifacts are not waveforms"). It
       derives the population off the last argument of every `os.path.join` in `capture-host/*.py` and
       asks both classifiers, and two names answered with a primary kind. `ADAPTERHCI.csv` is written at
       the capture root by `adapter_hci.py`, which declares itself "the `WEDGEFIRE.csv` shape" — and
       `WEDGEFIRE` has been listed here since its own round of this defect, so its sibling was in scope
       from the day it shipped. `NIGHT-REPORT.txt` is written to `<captures_root>/<night>/` by
       `night_report.py`, and a `.txt` in a night folder is the exact shape the bare-name default reads
       as a waveform. No census is quoted: the rig's corpus carries neither name, and the box is not
       read from here. The grep the line below was built with is now the gate, so a seventh name reds a
       test instead of waiting for a night folder. */
    if (/^(ADAPTERHCI|CPAP-INVENTORY|OXYLIFE|CLOCKSYNC|SESSIONDETECT|AS11CLOCK|WEDGEFIRE|MANIFEST|NIGHT-REPORT|QC-SUMMARY|STARTS|PMDNEG|WORN)\./.test(u)) return true;
    if (/^README[-_.]/.test(u)) return true;
    /* SAMPLE-VALIDITY-ENVELOPE §3.2 (2026-09-25) — the SAME defect a FOURTH time, and this one was
       measured before it was fixed: the validity sidecars `<base>RUNS.txt` / `<base>SEAMS.txt`
       (capture-host `writers.py` `_RunSidecar` / `_SeamSidecar`, shipped #2317) are named by APPENDING
       to the stream suffix — `…_PPGRUNS.txt`, `…_ECGRUNS.txt`, `…_ACCSEAMS.txt` — so `_PPG\b` and
       `_ECG\b` never match them, no companion suffix matches them, and BOTH `ppgKind` and `ecgKind`
       fell through to their bare-name default: measured on 2026-09-25, `Polar_VS_…_PPGRUNS.txt` →
       ppgKind `ppg` AND ecgKind `ecg`; `Polar_H10_…_ECGRUNS.txt` → the same. Every RUNS/SEAMS file in
       a night folder was queued as a RECORDING in both nodes (only the O2Ring's `_PPG2WRUNS` escaped,
       via the vendor pattern). A sidecar is never a waveform; `ppgKind` claims `_PPGRUNS` as the
       'runs' COMPANION before reaching this line, everything else lands here. */
    /* 2026-11-02 — the stream list above omitted `PPI` and `HR`, and the box writes `…_PPISEAMS.txt` (42 night
       folders) and `…_HRSEAMS.txt` (18). Both reached the ECG and PPG nodes as recordings. The suffix is now
       matched on ANY stream token, because `_SeamSidecar` / `_RunSidecar` name the file by appending to the
       stream suffix and a new stream must not reopen this. The companions (`_PPGRUNS`, `_ECGRUNS`, `_ACCRUNS`)
       are claimed by `ppgKind` / `ecgKind` BEFORE this function runs, so they keep their companion kinds. */
    if (/_[A-Z0-9]+(RUNS|SEAMS)\b|_[A-Z0-9]+(RUNS|SEAMS)\./.test(u)) return true;
    if (/^QC-|^\.|\.(JSON|JSONL|MD|LOG|YAML|YML|INI|CFG|PNG|JPG|PDF|ZIP)$/.test(u)) return true;
    return false;
  }

  // ECGDex ingest routing. The Polar H10 `*_ECG.txt` waveform is the PRIMARY; `*_RR/_HR/_ACC` are
  // companions (route to their cross-check loaders); every OTHER Polar stream (`*_PPG/_MAGN/_GYRO/
  // _TEMP/…` + `MARKER_*`) and any foreign-vendor signal → 'skip' (set aside, never QRS-analyzed).
  // A bare, suffix-less file defaults to ECG (a content-sniff in the app then guards a misnamed one).
  function ecgKind(name) {
    name = _wholeName(name);
    var u = name.toUpperCase();
    /* §6.4 — the vendor test comes FIRST here. It used to sit after the companion-suffix checks, so a
       rival chest strap's `_HR.txt` matched `_HR` and was admitted to the H10's device-HR lane before
       anything asked whose device it was. (Hoisting it is safe for ECG and would NOT be for `ppgKind`:
       the O2Ring's own `Wellue_*_PPG.txt` matches the spo2 vendor pattern and is PpgDex's legitimate
       finger PRIMARY — so that one keeps suffix-first ordering, deliberately.) */
    if (foreignVendor(name)) return 'skip';
    /* The validity sidecar (`…_ECGRUNS.txt`, SAMPLE-VALIDITY-ENVELOPE §3.2) is ECGDex's 'runs'
       companion, exactly as `_PPGRUNS.txt` is PpgDex's. Claimed HERE — after the vendor test, which
       is deliberately first in this classifier, and ABOVE `nonSignalName` — because `_ECG\b` does NOT
       match `_ECGRUNS` (there is no word boundary before RUNS), so without this line the file fell
       through to `nonSignalName` and was set aside as 'skip': a sidecar the box writes and nothing
       could ever read. The writer landed with `ECG_RUN_MIN = 30`; this is the half that reads it. */
    if (/_ECGRUNS\b|_ECGRUNS\./.test(u)) return 'runs';
    /* The clock-seam sidecar (`…_ECGSEAMS.txt`, capture-host `writers.py` `_SeamSidecar`) is ECGDex's
       'seams' companion, and a DISTINCT kind from 'runs': a blanking run and a clock seam carry
       different rows, different reasons and different refusals (SEAM-SIDECAR-CONSUMPTION §4, owner
       ruling 2026-11-05). Claimed on the same line of reasoning as `_ECGRUNS` above — `_ECG\b` does
       not match `_ECGSEAMS`, so `nonSignalName` set the file aside as 'skip' and the reader
       `ecgdex-dsp.js` shipped in #4407 could never be handed a byte of it from a browser drop. */
    if (/_ECGSEAMS\b|_ECGSEAMS\./.test(u)) return 'seams';
    // The ACC companion's own sidecar — a DISTINCT kind, never 'runs' (see signal-orchestrate).
    if (/_ACCRUNS\b|_ACCRUNS\./.test(u)) return 'accruns';
    if (/_ACC\b|_ACC\./.test(u)) return 'acc';
    if (/_RR\b|_RR\.|_PPI\b|_PPI\./.test(u)) return 'rr';
    if (/_HR\b|_HR\./.test(u)) return 'hr';
    if (/_ECG\b|_ECG\./.test(u)) return 'ecg';
    /* `MAGN?` — the N is OPTIONAL, exactly as in every sibling (DEEP-AUDIT-V §2.2 F10). DEEP-AUDIT-III
       §6.4a widened `ppgKind` (:118), `foreignKind` (:132) and `signal-orchestrate.js streamKind`
       (:395) to accept BOTH spellings — capture-host writes `_MAG.txt`, Polar Sensor Logger writes
       `_MAGN.txt` — and this one classifier was missed. Because `ecgKind` FAILS OPEN (its last line
       defaults a bare name to the ECG primary), a magnetometer file did not merely fail to be
       recognised: it became an ECG RECORDING. Measured on the real capture tree: **813 of 813**
       `*_MAG.txt` files classified `ecg` here while `ppgKind` on the same name said `magn`.
       Downstream that is not cosmetic — a 0-byte MAG survives the app's byte sniff, puts
       POLAR_VERITYSENSE into planIngest's ECG device-anchor set, and thereby admits Verity ARM-band
       `_ACC.txt` as ACC companions for H10 CHEST ECG, which changes exported `meta.position`. */
    if (/_(MAGN?|GYRO|PPG|TEMP|SKINTEMP|BARO|PRESSURE|ALTITUDE|SDKMODE|FEATURE)\b|_(MAGN?|GYRO|PPG|TEMP|SKINTEMP|BARO|PRESSURE|ALTITUDE|SDKMODE|FEATURE)\.|^MARKER[_.]/.test(u)) return 'skip';
    if (nonSignalName(name)) return 'skip'; // §6.4 — telemetry/sidecar/JSON is not a waveform
    return 'ecg'; // default — a bare waveform is the ECG
  }

  // The O2Ring's raw two-channel file (`…_PPG2W.txt`). The same session also has a 125 Hz `…_PPG.txt` pleth.
  var RING_RAW = /_PPG2W\.[^.]*$/i;
  // The raw file is 1.54 to 1.64 times the pleth's size in all 23 non-empty pairs of 2026-11-12 to
  // 2026-11-23, and the two files of each full night cover the same span. Below this ratio the raw file covers less of the session than the pleth.
  var RING_RAW_MIN_RATIO = 1.4;
  /* One ring session, two files: keep the one that PpgDex must analyze. The raw file wins when it covers
     the session; else the pleth does. `files` carry `name` and `size`, so the caller decides BEFORE it
     reads the bytes. Every other file passes through in order. → { kept, dropped } */
  function pickRingWave(files) {
    var by = {};
    (files || []).forEach(function (f) {
      by[f.name] = f;
    });
    var drop = {};
    Object.keys(by).forEach(function (nm) {
      if (!RING_RAW.test(nm)) return;
      var pleth = by[nm.replace(/_PPG2W(\.[^.]*)$/i, '_PPG$1')];
      if (!pleth) return;
      var covers = by[nm].size > 0 && by[nm].size >= RING_RAW_MIN_RATIO * pleth.size;
      drop[covers ? pleth.name : nm] = 1;
    });
    return {
      kept: (files || []).filter(function (f) {
        return !drop[f.name];
      }),
      dropped: (files || []).filter(function (f) {
        return drop[f.name];
      })
    };
  }

  // PpgDex ingest routing. The Polar Verity Sense `*_PPG.txt` optical waveform is the PRIMARY;
  // `*_ACC/_GYRO/_MAGN/_PPI` + `MARKER_*` are companions; device `*_HR` is ignored-with-note;
  // raw `*_ECG` (→ ECGDex) and any foreign-vendor signal → 'skip'. NOTE the asymmetry to ECG: PPG's
  // companion kinds are acc/gyro/magn/ppi (NOT ECG's rr/hr/acc) — kept node-specific by design.
  function ppgKind(name) {
    name = _wholeName(name);
    var u = name.toUpperCase();
    /* The validity sidecar (`…_PPGRUNS.txt`, SAMPLE-VALIDITY-ENVELOPE §3.2) is PpgDex's 'runs'
       companion — its text rides to `parsePPG(text, { runsText })` so the §∅ P5 cross-check can run.
       Claimed FIRST: `_PPG\b` does not match it (no boundary before RUNS), and without this line it
       fell through to the bare-name default and was queued as a PPG PRIMARY (measured 2026-09-25). */
    if (/_PPGRUNS\b|_PPGRUNS\./.test(u)) return 'runs';
    /* The O2Ring's raw two-channel stream and its own RUNS sidecar. `_PPG\b` cannot match `_PPG2W`, so
       the vendor test set the raw file aside although `parsePPG` reads it. */
    if (/_PPG2WRUNS\b|_PPG2WRUNS\./.test(u)) return 'runs';
    if (RING_RAW.test(u)) return 'ppg';
    /* The clock-seam sidecar (`…_PPGSEAMS.txt`, capture-host `writers.py` `_SeamSidecar`, which every
       device-clocked writer builds) is PpgDex's 'seams' companion, exactly as `_ECGSEAMS.txt` is
       ECGDex's one classifier up. Claimed HERE on the same reasoning as `_PPGRUNS`: `_PPG\b` does not
       match `_PPGSEAMS` (no word boundary before SEAMS), so until this line `nonSignalName` set the
       file aside as 'skip' and the box's own record of a clock discontinuity never reached the node
       that computes across it (residue row
       2026-11-05-four-clock-carrying-nodes-still-read-no-seam-sidecar). ONLY the PPG spelling is
       claimed here: `_PPISEAMS` and `_HRSEAMS` name streams this node does not place, and they keep
       their 'skip'. */
    if (/_PPGSEAMS\b|_PPGSEAMS\./.test(u)) return 'seams';
    if (/_ACCRUNS\b|_ACCRUNS\./.test(u)) return 'accruns'; // the ACC companion's sidecar, distinct from 'runs'
    if (/_PPG\b|_PPG\./.test(u)) return 'ppg';
    if (/_ACC\b|_ACC\./.test(u)) return 'acc';
    if (/_GYRO\b|_GYRO\./.test(u)) return 'gyro';
    if (/_MAGN?\b|_MAGN?\./.test(u)) return 'magn'; // §6.4 — capture-host writes _MAG.txt, PSL writes _MAGN.txt; motiondex-dsp.js knew both, these did not
    if (/_PPI\b|_PPI\./.test(u)) return 'ppi';
    if (/_HR\b|_HR\./.test(u)) return 'hr';
    if (/MARKER/.test(u)) return 'marker';
    if (/_ECG\b|_ECG\./.test(u)) return 'skip';
    /* DEEP-AUDIT-VI F12 — the H10's firmware `_RR.txt` is ECGDex's companion (`ecgKind` → 'rr');
       PpgDex's beat-interval companion is the Verity's `_PPI`. With no `_RR` branch the bare-name
       default queued `Polar_H10_*_RR.txt` as a PPG PRIMARY, and it died in parsePPG. Measured on the
       real 2026-08-30 folder: 2 of 2. */
    if (/_RR\b|_RR\./.test(u)) return 'skip';
    if (foreignVendor(name)) return 'skip';
    if (nonSignalName(name)) return 'skip'; // §6.4 — telemetry/sidecar/JSON is not a waveform
    return 'ppg'; // default — assume a bare waveform
  }

  // Precise foreign-stream label for a name a node routed to 'skip' (UI reporting / breakdown).
  function foreignKind(name) {
    name = _wholeName(name);
    var u = name.toUpperCase();
    if (/_PPG\b|_PPG\./.test(u)) return 'ppg';
    if (/_MAGN?\b|_MAGN?\./.test(u)) return 'magn'; // §6.4 — capture-host writes _MAG.txt, PSL writes _MAGN.txt; motiondex-dsp.js knew both, these did not
    if (/_GYRO\b|_GYRO\./.test(u)) return 'gyro';
    if (/_ECG\b|_ECG\./.test(u)) return 'ecg';
    if (/_RR\b|_RR\./.test(u)) return 'rr'; // DEEP-AUDIT-VI F12 — the H10 RR companion PpgDex now sets aside
    var fv = foreignVendor(name);
    if (fv) return fv;
    return 'skip';
  }

  // First-line header content-sniff (defence in depth): a file fed as a node's PRIMARY waveform —
  // by a primary-ish name, or suffix-less so it defaulted — but whose FIRST LINE positively names a
  // different stream. NODE-NEUTRAL: returns the recognised stream ('ecg'/'ppg'/'gyro'/'magn'/'acc'/
  // 'spo2'/'cgm') or null for a header-less / bare-numeric / unrecognised first line; the CALLER
  // decides which verdict is "foreign" for its node (ECG: anything≠'ecg'; PPG: anything≠'ppg').
  // Conservative by construction — a plain numeric `.dat` waveform sniffs null → passes as primary.
  function sniffFirstLine(line) {
    var first = String(line == null ? '' : line)
      .trim()
      .toLowerCase();
    if (!first) return null;
    if (/ecg\s*\[/.test(first)) return 'ecg'; // "…;ecg [uV]"
    if (/channel\s*\d/.test(first) || /\bambient\b/.test(first)) return 'ppg'; // Verity optical header
    if (/\[\s*dps\s*\]/.test(first)) return 'gyro'; // X [dps]
    if (/[xyz]\s*\[\s*g\s*\]/.test(first)) return 'magn'; // X [G] (Gauss)
    if (/[xyz]\s*\[\s*mg\s*\]/.test(first)) return 'acc'; // X [mg]
    if (/\bspo2\b|spo₂|oxygen\s*level|\bpleth\b|pulse\s*rate|\bsao2\b|\bperfusion\b/.test(first)) return 'spo2';
    if (/\bglucose\b|\bmg\/dl\b|\bmmol\/l\b/.test(first)) return 'cgm';
    return null; // unrecognised header or numeric first row → caller treats as its primary
  }

  // ── §4 (ECG-INGEST-FOLLOWUPS-II) · ECGDex DROP-PLAN — pure, DOM-free, NAME-ONLY ───────────────
  // Lifts the ORCHESTRATION of ecgdex-app.js loadFiles (bucket → device-anchor companion filter →
  // _RR-over-_PPI → de-dupe → part-group) out of the app so it is a TESTABLE, gate-backed surface
  // instead of live-only code (the equiv gate drives compute({text}); render-coverage drives
  // genSynthetic — NEITHER drives a multi-file drop, so this routing was previously ungated). The
  // app CONSUMES this (no second drifting copy). It is NAME-only: the caller still runs the async
  // header content-sniff (it needs file bytes) and feeds its verdicts via opts.sniffedForeign.
  //
  // _groupParts/_dedupeGroups are byte-faithful mirrors of the app's groupFileParts /
  // dedupeCompanionGroups (which now live ONLY here). They operate on any {name}-bearing item and
  // return the SAME object references grouped, so the app gets its File objects back with no remap.
  // partKey is INJECTED (DSP.partKey) to keep this module DSP-free; planIngest falls back to _partKey.
  function _groupParts(items, pk) {
    var groups = {},
      order = [];
    items.forEach(function (it, idx) {
      var k = pk ? pk(it.name) : null;
      var base = k ? '\u0001' + k.base : '\u0000' + idx + '_' + it.name; // singles unique
      if (!groups[base]) {
        groups[base] = [];
        order.push(base);
      }
      groups[base].push(it);
    });
    return order.map(function (b) {
      var arr = groups[b];
      arr.sort(function (x, y) {
        var px = pk && pk(x.name),
          py = pk && pk(y.name);
        return (px ? px.part : 1) - (py ? py.part : 1);
      });
      return arr;
    });
  }
  // ── IV §2 (ECG-INGEST-FOLLOWUPS-IV) · SHARED planner primitives — ONE source each, called by BOTH
  //    planIngest (ECG) and planIngestPpg (PPG), so the device-session dedupe + the device-eligibility
  //    predicate can't drift between the two planners (the two-copy trap ecgKind/ppgKind closed at the
  //    classifier layer, here kept closed one layer up). ────────────────────────────────
  //
  // Dedupe by device-session signature (deviceKey@stampMs); keep the FIRST occurrence of each
  // identifiable session, others → dropped. A unit WITHOUT a device+stamp signature always passes
  // (kept) — we only disambiguate identifiable sessions. nameOf extracts the signature name from a unit
  // (default u.name; pass g=>g[0].name for part-GROUPS, where a genuine multi-part stream is ONE group).
  function _dedupeBySession(units, nameOf) {
    nameOf =
      nameOf ||
      function (u) {
        return u && u.name;
      };
    var seen = {},
      kept = [],
      dropped = [];
    units.forEach(function (u) {
      var nm = nameOf(u),
        dk = deviceKey(nm),
        st = stampMs(nm);
      var sig = dk != null && st != null ? dk + '@' + st : null;
      if (sig && seen[sig]) {
        dropped.push(u);
        return;
      }
      if (sig) seen[sig] = 1;
      kept.push(u);
    });
    return { kept: kept, dropped: dropped };
  }
  // Device-eligibility predicate: a candidate is eligible vs an anchor UNLESS it carries a DIFFERENT
  // Polar device id. anchor = a device-key STRING (PPG single-primary), an OBJ/set of keys (ECG multi-
  // device drop), or null (no anchor → all eligible). A bare / non-Polar candidate (deviceKey null) is
  // always eligible (→ the caller's nearest-stamp fallback disambiguates).
  function _isDeviceEligible(candidateName, anchor) {
    if (anchor == null) return true;
    var cd = deviceKey(candidateName);
    if (!cd) return true;
    return typeof anchor === 'string' ? cd === anchor : !!anchor[cd];
  }
  /* PpgDex pairs each `_PPG` with its own files, so it must also judge a name that carries NO device key.
     A ring pleth (`Wellue_O2Ring_…_PPG.txt`) has none. It therefore had no anchor, and every file of the
     drop was eligible: the arm sensor's ACC gated the finger's beats and its RUNS sidecar cut the
     finger's coverage. A ring `_PPGRUNS` has none either, so the arm sensor's `_PPG` could take it.
     One rule closes both directions. Two keys must match. A missing key pairs only with the same session
     name before the suffix. Two bare names stay eligible, because neither says where it came from. */
  function _sessionBase(name) {
    var u = _wholeName(name)
      .toUpperCase()
      .replace(/\.[^.]*$/, '')
      .replace(/\s*\(\d+\)$/, ''); // the ` (2)` that a browser adds to a second copy
    // A suffix holds a letter: in `20260905_223000.txt` the last part is the time, and the whole name is the session.
    var m = u.match(/^(.+)_[A-Z0-9]*[A-Z][A-Z0-9]*$/);
    return m ? m[1] : u;
  }
  function _isBareName(name) {
    return !deviceKey(name) && !foreignVendor(name) && !/(^|[^0-9])20\d{6}/.test(String(name == null ? '' : name));
  }
  function _pairsWithPrimary(candidateName, primaryName) {
    var pd = deviceKey(primaryName);
    if (pd && deviceKey(candidateName)) return _isDeviceEligible(candidateName, pd);
    if (_isBareName(candidateName) && _isBareName(primaryName)) return true;
    return _sessionBase(primaryName) === _sessionBase(candidateName);
  }
  /* A primary that is one by DEFAULT only (`…_EVENTS.txt`, a name no rule knows) must not displace the file
     that NAMES the stream. The de-dupe keeps the first of a session, so the default-only file won when it
     came first in the drop. It is set aside here when its session also has a named file, in either order.
     Alone in its session it stays a recording, because a bare waveform is legitimate. → { kept, dropped } */
  function _setAsideDefaults(units, nameOf, isNamed) {
    var sigOf = function (u) {
        var dk = deviceKey(nameOf(u)),
          st = stampMs(nameOf(u));
        return dk != null && st != null ? dk + '@' + st : null;
      },
      named = {},
      kept = [],
      dropped = [];
    units.forEach(function (u) {
      if (isNamed(nameOf(u))) named[sigOf(u)] = 1;
    });
    units.forEach(function (u) {
      var sig = sigOf(u);
      (sig && named[sig] && !isNamed(nameOf(u)) ? dropped : kept).push(u);
    });
    return { kept: kept, dropped: dropped };
  }
  // drop a duplicate same-device-session companion GROUP (keep the first) so a sidecar dropped twice
  // doesn't clobber its lane by load order. Thin wrapper over the shared _dedupeBySession (IV §2);
  // groups without a device+session signature pass through untouched.
  function _dedupeGroups(groups) {
    return _dedupeBySession(groups, function (g) {
      return g[0].name;
    }).kept;
  }
  // The PPG companion PICK that planIngestPpg deliberately keeps app-side (it needs the PARSED rec.t0Ms
  // a NAME-only planner can't see): given device-eligible candidates (each carrying .stampMs) + a
  // reference ms, return the candidate whose stamp is CLOSEST to refMs — ties → FIRST, null on empty.
  // Extracted from ppgdex-app.js loadFiles so the PPG-UNIQUE pick is headless + gate-backed (IV §1).
  // §10.2 — a sidecar shares its primary's session (stamps differ by seconds); >1 day apart ⇒ a
  // different recording. Deliberately generous so no real same-session companion is ever rejected.
  var PICK_MAX_GAP_MS = 24 * 3600000;
  function pickNearestByStamp(candidates, refMs) {
    candidates = Array.isArray(candidates) ? candidates : [];
    if (!candidates.length) return null;
    // DEEP-AUDIT-II §10.2/§10.3 — a sidecar is written in its primary's recording session, so its
    // filename stamp is close to refMs. Two corrections to the former `|stampMs||0 − refMs||0|`:
    //   §10.3 a null/unparseable stamp is UNKNOWN, NOT epoch 0 (scoring it 0 ranked absence as ~58 y
    //         away — silently dropped — and, when refMs was null, collapsed the compare to |stampMs|).
    //   §10.2 a stamp more than a day from the reference is a DIFFERENT recording, never a companion —
    //         pairing it rendered a green agreement and silently rewrote which beats reached the HRV
    //         numbers. With no reference stamp distance is undefined, so a lone candidate is returned
    //         only when it is the sole option.
    if (refMs == null) return candidates.length === 1 ? candidates[0] : null;
    var best = null,
      bd = Infinity;
    for (var i = 0; i < candidates.length; i++) {
      var s = candidates[i].stampMs;
      if (s == null) continue; // §10.3 — unscoreable stamp is not epoch 0
      var d = Math.abs(s - refMs);
      if (d > PICK_MAX_GAP_MS) continue; // §10.2 — too far apart to be the same session's sidecar
      if (d < bd) {
        bd = d;
        best = candidates[i];
      }
    }
    return best;
  }
  /* WHICH RECORDING TAKES WHICH COMPANION (DI-3, DI-4). Every companion of a drop went into one lane for
     all its recordings, and the page kept the last one read. In a drop of two nights the first recording
     took the RR of the second, and in a drop of two straps the device was no guard, because each strap was
     in the anchor. Now a companion goes to the recording that is nearest to it by stamp, and a recording
     takes the nearest one of those that came to it.
     - One recording: each file that passed the device filter can pair with it, as before.
     - Two or more: `_pairsWithPrimary` decides, the rule that PpgDex uses.
     - Two stamps more than a day apart never pair (`PICK_MAX_GAP_MS`).
     - A companion with no stamp pairs when exactly one recording can take it. No order of files decides.
     The choice of the firmware RR over the PPI is made for each recording: a night with a PPI only keeps it
     when another night of the drop has an RR.
     → { taken: [{rr,hr,acc,runs,seams,accruns}], leftOut: Map(group → 'unpaired' | 'supersededppi') } */
  function _companionsByGroup(ecgGroups, lanes, isPPI) {
    var leftOut = new Map(),
      nameOf = function (g) {
        return g[0].name;
      },
      gapMs = function (a, b) {
        if (_sessionBase(a) === _sessionBase(b)) return 0;
        var sa = stampMs(a),
          sb = stampMs(b);
        return sa == null || sb == null ? null : Math.abs(sa - sb);
      };
    var pick = function (groups) {
      var best = ecgGroups.map(function () {
        return null;
      });
      groups.forEach(function (c) {
        var at = -1,
          gap = null,
          unknown = [];
        ecgGroups.forEach(function (g, i) {
          if (ecgGroups.length > 1 && !_pairsWithPrimary(nameOf(c), nameOf(g))) return;
          var d = gapMs(nameOf(c), nameOf(g));
          if (d == null) unknown.push(i);
          else if (d <= PICK_MAX_GAP_MS && (gap == null || d < gap)) {
            at = i;
            gap = d;
          }
        });
        if (at < 0 && unknown.length === 1) at = unknown[0];
        var prior = at < 0 ? null : best[at];
        if (at < 0 || (prior && (gap == null || (prior.gap != null && prior.gap <= gap)))) {
          leftOut.set(c, 'unpaired');
          return;
        }
        if (prior) leftOut.set(prior.group, 'unpaired');
        best[at] = { group: c, gap: gap };
      });
      return best.map(function (b) {
        return b && b.group;
      });
    };
    var byLane = {
      ppi: pick(
        lanes.rr.filter(function (g) {
          return isPPI(nameOf(g));
        })
      ),
      rr: pick(
        lanes.rr.filter(function (g) {
          return !isPPI(nameOf(g));
        })
      )
    };
    ['hr', 'acc', 'runs', 'seams', 'accruns'].forEach(function (k) {
      byLane[k] = pick(lanes[k]);
    });
    var taken = ecgGroups.map(function (_g, i) {
      var rr = byLane.rr[i],
        ppi = byLane.ppi[i];
      if (rr && ppi) leftOut.set(ppi, 'supersededppi');
      return { rr: rr || ppi, hr: byLane.hr[i], acc: byLane.acc[i], runs: byLane.runs[i], seams: byLane.seams[i], accruns: byLane.accruns[i] };
    });
    return { taken: taken, leftOut: leftOut };
  }
  // items: [{name, …}] (the whole drop; the SAME references flow into the returned groups).
  // opts.activeDeviceKey : the loaded recording's device key (RESULT.deviceKey) — the anchor for a
  //        companions-ONLY drop (no ECG present). null = none.
  // opts.sniffedForeign  : Map|obj name→foreignKind for ecg-NAMED items the caller's content-sniff
  //        reclassified as foreign (a misnamed MAGN/PPG/…); default none → every ecg-named is real.
  // opts.partKey         : the multipart splitter (DSP.partKey); absent → this file's own copy of it.
  // → { ecgGroups: [[item,…],…],                                  // ordered part-groups, one recording each
  //     companionLanes: { rr:[[item,…]], hr:[[…]], acc:[[…]], runs:[[…]], seams:[[…]], accruns:[[…]] },  // deduped part-groups per lane
  //                                                               // ⚠️ step (5) device-filters rr/hr/acc ONLY
  //     companionsByGroup: [{ rr, hr, acc, runs, seams, accruns }],  // one per ecgGroup, in its order: the part-group it takes, or null
  //     skipped: [{name, kind, device?}] }                        // skip-bucket + sniff-foreign + foreign-device + dup-night + unpaired
  function planIngest(items, opts) {
    opts = opts || {};
    var pk = opts.partKey || _partKey,
      sf = opts.sniffedForeign || null;
    var sfGet = function (name) {
      return sf ? (typeof sf.get === 'function' ? sf.get(name) : sf[name]) : undefined;
    };
    items = Array.isArray(items) ? items : [];
    // (1) bucket by name classification (the SAME ecgKind the app + the routing-table test use)
    var byKind = /** @type {{ ecg:any[], rr:any[], hr:any[], acc:any[], runs:any[], seams:any[], accruns:any[], skip:any[] }} */ ({
      ecg: [],
      rr: [],
      hr: [],
      acc: [],
      runs: [],
      seams: [],
      accruns: [],
      skip: []
    });
    /* `runs` MUST have a bucket of its own. The line below falls back to `byKind.ecg` for any kind
       without one, so the moment `ecgKind` learned to return 'runs' the sidecar landed in the PRIMARY
       waveform bucket — and `_dedupeBySession` then dropped it against the real `_ECG.txt` it shares a
       device and stamp with, setting it aside as a 'duplicate'. Measured before the fix: the sidecar
       reached `skipped: [{kind:'duplicate'}]` and no lane at all. A fail-open default is why adding a
       classifier value without its bucket is never inert here. `seams` joined on 2026-11-05 and
       carries its own bucket for that reason, not for symmetry. */
    items.forEach(function (it) {
      (byKind[ecgKind(it.name)] || byKind.ecg).push(it);
    });
    // (2) skip bucket → foreign (precise label for the UI breakdown)
    /** @type {{name:any, kind:any, device?:any}[]} */
    var skipped = byKind.skip.map(function (it) {
      return { name: it.name, kind: foreignKind(it.name) };
    });
    // (3) the caller's header content-sniff: a name-'ecg' item it reclassified as foreign is set aside
    //     with its sniffed kind; the rest are real ECG (drop order preserved).
    var realEcg = [];
    byKind.ecg.forEach(function (it) {
      var fk = sfGet(it.name);
      if (fk) skipped.push({ name: it.name, kind: fk });
      else realEcg.push(it);
    });
    // (4) device anchor: this drop's ECG device(s), else (companions-only drop) the active recording's device
    var anchor = null,
      hasDev = false,
      dev = {};
    realEcg.forEach(function (it) {
      var dk = deviceKey(it.name);
      if (dk) {
        dev[dk] = 1;
        hasDev = true;
      }
    });
    if (hasDev) anchor = dev;
    else if (opts.activeDeviceKey) {
      anchor = {};
      anchor[opts.activeDeviceKey] = 1;
    }
    // (5) device-id companion filter: a foreign-device sidecar is set aside (otherdevice), never attached.
    //     The eligibility predicate is the shared _isDeviceEligible (IV §2; anchor is the device SET here).
    /* EVERY companion lane is filtered here, the three SIDECAR lanes included. `runs`, `seams` and
       `accruns` were absent from this list until 2026-11-06, and the `runs` lane's own comment below
       claimed the filter it never got. One drop of two H10 sessions therefore produced opposite
       outcomes: the foreign `_ACC` landed in `skipped` as 'otherdevice' while the foreign `_ECGSEAMS`
       kept its lane. `ecgdex-app.js` `_pickSidecarFor` then pairs by nearest filename stamp and reads
       no device, so the foreign sidecar won whenever the primary's own sidecar was absent — and a
       wrong session's seam rows make `epochEngine` refuse epochs this recording never carried.
       A device-LESS sidecar still passes (`_isDeviceEligible` returns true), so the nearest-stamp
       pick keeps its one legitimate job. */
    if (anchor) {
      ['rr', 'hr', 'acc', 'runs', 'seams', 'accruns'].forEach(function (kind) {
        var keep = [];
        byKind[kind].forEach(function (it) {
          if (_isDeviceEligible(it.name, anchor)) keep.push(it);
          else skipped.push({ name: it.name, kind: 'otherdevice', device: deviceKey(it.name) });
        });
        byKind[kind] = keep;
      });
    }
    // (6) _RR over _PPI: a Polar H10 session ships both → prefer firmware _RR; use _PPI only when no _RR.
    //     With an ECG in the drop, step (9) makes this choice for each recording.
    var isPPI = function (n) {
      return /_PPI\b|_PPI\./i.test(_wholeName(n));
    };
    if (
      !realEcg.length &&
      byKind.rr.some(function (it) {
        return !isPPI(it.name);
      })
    )
      byKind.rr = byKind.rr.filter(function (it) {
        if (!isPPI(it.name)) return true;
        /* The PPI file is set aside by design and it is still a dropped file, so `skipped` names it.
           An empty list told the reader that every file was used. */
        skipped.push({ name: it.name, kind: 'supersededppi' });
        return false;
      });
    // (7) companion lanes: part-group, then de-dupe a duplicated same-device-session sidecar group
    var _rrGroups = function (ppi) {
      return _dedupeGroups(
        _groupParts(
          byKind.rr.filter(function (it) {
            return isPPI(it.name) === ppi;
          }),
          pk
        )
      );
    };
    var companionLanes = {
      // an `_RR` and a `_PPI` of one session share device and stamp, so each kind is de-duped on its own
      rr: _rrGroups(false).concat(_rrGroups(true)),
      hr: _dedupeGroups(_groupParts(byKind.hr, pk)),
      acc: _dedupeGroups(_groupParts(byKind.acc, pk)),
      // SAMPLE-VALIDITY-ENVELOPE §3.2 — the `_ECGRUNS.txt` validity sidecar, device-filtered and
      // part-grouped like every other companion. The app picks the nearest by FILENAME stamp, because
      // its text must reach parseECGText BEFORE a parsed rec.t0Ms exists to pair on.
      runs: _dedupeGroups(_groupParts(byKind.runs, pk)),
      // SEAM-SIDECAR-CONSUMPTION §4 — the `_ECGSEAMS.txt` clock-seam sidecar, paired by the app the
      // same way and for the same reason: `parseECGText` needs its text before a rec.t0Ms exists.
      seams: _dedupeGroups(_groupParts(byKind.seams, pk)),
      accruns: _dedupeGroups(_groupParts(byKind.accruns, pk))
    };
    // (8) ECG groups: part-group, then de-dupe a duplicate night (same device id + structured start
    //     stamp) via the shared _dedupeBySession (IV §2); each dropped group → a 'duplicate' set-aside.
    var _firstName = function (g) {
      return g[0].name;
    };
    var _ecgNamed = _setAsideDefaults(_groupParts(realEcg, pk), _firstName, function (n) {
      return /_ECG\b|_ECG\./i.test(_wholeName(n));
    });
    _ecgNamed.dropped.forEach(function (g) {
      g.forEach(function (it) {
        skipped.push({ name: it.name, kind: 'skip' });
      });
    });
    var _ecgDed = _dedupeBySession(_ecgNamed.kept, _firstName);
    _ecgDed.dropped.forEach(function (g) {
      skipped.push({ name: g[0].name, kind: 'duplicate' });
    });
    var ecgGroups = _ecgDed.kept;
    // (9) each recording takes its OWN companions; the lanes then hold the taken groups only.
    var companionsByGroup = _companionsByGroup(ecgGroups, companionLanes, isPPI);
    if (ecgGroups.length)
      Object.keys(companionLanes).forEach(function (kind) {
        companionLanes[kind] = companionLanes[kind].filter(function (g) {
          var why = companionsByGroup.leftOut.get(g);
          if (why)
            g.forEach(function (it) {
              skipped.push({ name: it.name, kind: why });
            });
          return !why;
        });
      });
    return { ecgGroups: ecgGroups, companionLanes: companionLanes, companionsByGroup: companionsByGroup.taken, skipped: skipped };
  }

  // ── §1 (ECG-INGEST-FOLLOWUPS-III) · PpgDex DROP-PLAN — pure, DOM-free, NAME-ONLY ────────────────
  // The PpgDex sibling of planIngest. PpgDex's loadFiles is CONTENT-first — it reads every file's text
  // up front, folds multipart via DSP.mergeMultipart on PARSED objects, and picks the nearest companion
  // by the PARSED rec.t0Ms — so a single NAME-only planner CANNOT own the final pick the way the ECG
  // planner owns its global lanes. What IS name-based — classify · skip/foreign · duplicate-session
  // set-aside · per-primary device-ELIGIBILITY — lifts HERE so the mixed Sense+H10 split and the
  // duplicate-`_PPG` set-aside are gate-backed DIRECTLY (mirroring §4's ECG group); the app keeps the
  // rec.t0Ms nearest pick over the returned eligible candidates. TWO asymmetries to planIngest:
  //   • companion kinds are acc/gyro/magn/ppi/marker (NOT rr/hr/acc) and association is PER-PRIMARY
  //     (each `_PPG` picks its own nearest eligible sidecar) → the return is eligibleByPrimary, not
  //     global lanes; device `_HR` is its own ignored-with-note lane (`hr`).
  //   • there is NO partKey fold here — PpgDex folds multipart content-side (DSP.mergeMultipart) BEFORE
  //     calling, so items arrive already merged.
  //
  // items: [{name, …}] — the POST-merge parsed objects; the SAME refs flow back in ppgPrimaries +
  //        eligibleByPrimary (refs, not bare names) so the app reparses their .text with NO remap.
  // opts.sniffedForeign : Map|obj name→foreignKind for ppg-NAMED items the caller's first-line content-
  //        sniff reclassified as foreign (a misnamed ECG/SpO₂/CGM/sensor-axis); default none → all real.
  // → { ppgPrimaries: [item,…],                                              // deduped real PPG, drop order
  //     eligibleByPrimary: { name → { acc:[item,…], gyro, magn, ppi, marker } },  // device-eligible per kind
  //     hr: [item,…],                                                        // device-HR lane (ignored-with-note)
  //     skipped: [{name, kind}] }                                            // foreign + sniff-foreign + duplicate
  function planIngestPpg(items, opts) {
    opts = opts || {};
    var sf = opts.sniffedForeign || null;
    var sfGet = function (name) {
      return sf ? (typeof sf.get === 'function' ? sf.get(name) : sf[name]) : undefined;
    };
    items = Array.isArray(items) ? items : [];
    var COMPANION = ['acc', 'gyro', 'magn', 'ppi', 'marker', 'runs', 'accruns', 'seams'];
    // (1) classify by name (the SAME ppgKind the app + routing-table test use); a name-'ppg' item the
    //     caller's content-sniff flagged foreign (sniffedForeign) is set aside with its sniffed kind.
    //     'runs' is the `_PPGRUNS.txt` validity sidecar (SAMPLE-VALIDITY-ENVELOPE §3.2) — device-eligible
    //     like every other companion; the app picks the nearest by FILENAME stamp because its text must
    //     reach parsePPG itself, before a parsed rec.t0Ms exists.
    //     'seams' is the `_PPGSEAMS.txt` clock-seam sidecar (SEAM-SIDECAR-CONSUMPTION §4) and rides the
    //     same road for the same reason — its text reaches parsePPG, so the pick is by filename stamp.
    //     EVERY kind in COMPANION is device-filtered by the one `_isDeviceEligible` pass at (3) below,
    //     so a new lane here cannot inherit the enumerated-kind gap that ECG's `planIngest` step (5)
    //     carries (row 2026-11-05-three-sidecar-lanes-skip-the-device-id-companion-filter).
    var ppgCand = [],
      hr = [],
      comp = { acc: [], gyro: [], magn: [], ppi: [], marker: [], runs: [], accruns: [], seams: [] },
      skipped = [];
    items.forEach(function (it) {
      var k = ppgKind(it.name);
      if (k === 'ppg') {
        var fk = sfGet(it.name);
        if (fk && fk !== 'ppg') {
          skipped.push({ name: it.name, kind: fk });
          return;
        }
      }
      if (k === 'skip') {
        skipped.push({ name: it.name, kind: foreignKind(it.name) });
        return;
      }
      if (k === 'ppg') ppgCand.push(it);
      else if (k === 'hr') hr.push(it);
      else if (comp[k]) comp[k].push(it);
    });
    // (2) same-session de-dupe via the shared _dedupeBySession (IV §2): a session dropped twice shares
    //     device id + structured stamp → keep the first, set the rest aside (a DISTINCT session has a
    //     different stamp → still loads separately).
    var _ppgNamed = _setAsideDefaults(
      ppgCand,
      function (it) {
        return it.name;
      },
      function (n) {
        return /_PPG\b|_PPG\.|_PPG2W\./i.test(_wholeName(n));
      }
    );
    _ppgNamed.dropped.forEach(function (it) {
      skipped.push({ name: it.name, kind: 'skip' });
    });
    var _ppgDed = _dedupeBySession(_ppgNamed.kept);
    _ppgDed.dropped.forEach(function (it) {
      skipped.push({ name: it.name, kind: 'duplicate' });
    });
    var ppgPrimaries = _ppgDed.kept;
    // (3) per-primary ELIGIBILITY via _pairsWithPrimary: same device, or the same session name when a key
    //     is missing, or two bare names. The app's nearest-stamp pick (DexIngest.pickNearestByStamp, with
    //     the PARSED rec.t0Ms) then chooses among them.
    var eligibleByPrimary = {};
    ppgPrimaries.forEach(function (pf) {
      var elig = {};
      COMPANION.forEach(function (k) {
        elig[k] = comp[k].filter(function (c) {
          /* The raw ring file takes its own RUNS sidecar alone, and no other primary takes that one. Its pleth
             twin has the same session name, so the pairing rule below cannot tell the two sidecars apart. */
          if (RING_RAW.test(pf.name)) return c.name.toUpperCase() === pf.name.toUpperCase().replace(/_PPG2W\./, '_PPG2WRUNS.');
          if (/_PPG2WRUNS\b/i.test(c.name)) return false;
          // The phone writes `MARKER_<stamp>.txt` for the whole session and names no device in it.
          if (k === 'marker' && !deviceKey(c.name)) return true;
          return _pairsWithPrimary(c.name, pf.name);
        });
      });
      eligibleByPrimary[pf.name] = elig;
    });
    // (4) a companion that no recording of the drop can take is a dropped file too, so `skipped` names it.
    //     A drop with no recording has its own report. A marker with no device pairs with every recording.
    if (ppgPrimaries.length)
      COMPANION.forEach(function (k) {
        comp[k].forEach(function (c) {
          var taken = ppgPrimaries.some(function (pf) {
            return eligibleByPrimary[pf.name][k].indexOf(c) >= 0;
          });
          if (!taken && k !== 'marker') skipped.push({ name: c.name, kind: 'unpaired' });
        });
      });
    return { ppgPrimaries: ppgPrimaries, eligibleByPrimary: eligibleByPrimary, hr: hr, skipped: skipped };
  }
  /* The sentence that names the unpaired files of a plan, or ''. A folder drop can hold hundreds, so it
     prints the first six and counts the rest. */
  function unpairedNote(skipped) {
    var un = (skipped || []).filter(function (s) {
      return s.kind === 'unpaired';
    });
    if (!un.length) return '';
    var shown = un
      .slice(0, 6)
      .map(function (s) {
        return s.name;
      })
      .join(', ');
    return ' Not used, because no recording of this drop is from the same device and session: ' + shown + (un.length > 6 ? ' and ' + (un.length - 6) + ' more' : '') + '.';
  }

  root.DexIngest = {
    deviceKey: deviceKey,
    stampMs: stampMs,
    // §2.7 — exposed so a node riding this bundle validates a stamp through THIS copy instead of
    // starting a second one. `ppgdex-app.js` reads its own two filename patterns and calls this.
    stampMk: _stampMk,
    foreignVendor: foreignVendor,
    ecgKind: ecgKind,
    ppgKind: ppgKind,
    pickRingWave: pickRingWave,
    foreignKind: foreignKind,
    sniffFirstLine: sniffFirstLine,
    planIngest: planIngest,
    planIngestPpg: planIngestPpg,
    unpairedNote: unpairedNote,
    pickNearestByStamp: pickNearestByStamp
  };
})(typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : this);
