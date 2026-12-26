/*
 * sensor-trio-night.js — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0 (the "License"); you may not
 * use this file except in compliance with the License. See the LICENSE and
 * NOTICE files at the project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * ONE NIGHT'S THREE-CORNERED HAT — the landing page for the monitor's "3 corner hat" click.
 *
 * sensor-trio-power-analysis answers "HOW MANY windows pin a sensor's σ?" — a Monte-Carlo sweep
 * whose figures are empty until a long simulation runs, with one real-data overlay. Opened from
 * the Nights ledger with a single night's files, four of its six panels stay blank by
 * construction (measured 2026-09-22). This page answers the question that click actually asks:
 * WHAT DID THIS NIGHT'S HAT SOLVE TO, and what did it solve it from?
 *
 * BUILT ON THE SUITE'S OWN ENGINES, not the harness idiom: ans-design.css for the surface,
 * hrvdex-chart.js (the first-party Chart-shaped canvas engine) for the time-series figures,
 * hand-authored SVG (the house norm for every other node, THIRD-PARTY.md) for the σ-with-CI and
 * correlation figures, entrance-guard.js so a frozen timeline (print / PDF / capture) cannot leave
 * the cards at opacity 0.
 *
 * NOTHING STATISTICAL RUNS HERE. Same kernel, same worker (sensor-trio-worker.js `realNight` with
 * `wantSeries`), same classifier, same corner gates. The derivations that need the aligned series
 * — the bootstrap CI `wantSeries` skips, the running hat over prefixes, the sd of each pairwise
 * difference, the per-corner confidence means, the per-minute display bins — run in the worker's
 * `nightDerive` job, so this file carries no estimator of its own to drift from the gated one.
 *
 * LITERATURE — VALIDATION REFERENCES, NEVER RUNTIME INPUTS (LITERATURE-USE-POLICY-2026-07-11 §1/§2;
 * INTEGRATOR-TCH-REALDATA-VALIDATION-2026-07-06 §8/§9). Drawn as labelled marks and cited in prose;
 * never fed to a number, never promoted to an evidence badge (there is no registry entry for a
 * TCH σ̂, and `no-fabricated-tier` exists to stop exactly that). Anchors, rest/sleep vs ECG criterion:
 *   · H10 (chest ECG) — the criterion device in essentially every wearable-HR study (≈0 by
 *     construction): Schweizer & Gilgen-Ammann 2025, JMIR Cardio, doi:10.2196/67110; Budig 2021,
 *     Sensors, doi:10.3390/s22010180.
 *   · Verity Sense (upper-arm PPG) — MAE 1.43 bpm, bias −0.05 bpm (Schweizer & Gilgen-Ammann 2025).
 *   · wrist/arm PPG in sleep — MAE < 1 beat (Rehman 2024, Sensors); meta-analysis mean difference
 *     −0.40 bpm in sleep (Zhang 2020, J Sports Sci).
 *   · O2Ring (finger pulse) — no published HR-MAE; validated for ODI/OSA screening, AUC 0.91
 *     (Tisyakorn 2024, Sleep Breath, doi:10.1007/s11325-024-03232-9); ring nocturnal HR is low-bias
 *     (Cao 2021, JMIR).
 *   The published statistic is MAE (trueness); TCH σ̂ is reference-free precision. For a zero-mean
 *   Gaussian error σ ≈ MAE·√(π/2) ≈ 1.253·MAE — an order-of-magnitude and RANKING check, not an
 *   identity (§8, statistic caveat). Method precedent: the N-cornered hat and its maximum-likelihood
 *   form, non-negative by construction (Schatzman 2020 IFCS-ISAF, 2021); the Groslambert covariance
 *   that outperforms TCH on the negative-variance case (Calosso et al. 2018, IEEE TUFFC); the same
 *   3CH transplanted to atmospheric datasets with the same unknown-correlation limit (Sjoberg et al.
 *   2021, J Atmos Oceanic Tech). Pooled reference: Figure 3 draws two marks per corner from the
 *   published record (window.TCH_REFERENCE_RECORD) — the median hat σ̂ over its nights and the σ
 *   measured against the firmware-RR reference. The gap between them is the hat's own bias on that
 *   corner. The July §11 corpus medians this page used to draw are retired: 24 nights, superseded.
 *
 * ABSENCE IS NULL: a gated or negative-variance corner is `null` from the worker and renders as an
 * absence here — never 0, never a placeholder inside the σ axis. Clock Contract §5: the worker's keys
 * are floor-seconds of floating wall-clock ms; the time axis reads them back with getUTC* only.
 * 100 % local: drag-drop / monitor injection only, connect-src 'none'. An ANALYSIS tool, not a
 * bundled node — no ganglior export, no provenance fragment.
 */
(function () {
  'use strict';
  // the trio family's device palette (the paper's captions: O2Ring amber · H10 teal · Verity purple)
  const DEV = {
    h10: { name: 'Polar H10', kind: 'chest ECG', col: '#3DE0D0', rgb: '61,224,208' },
    verity: { name: 'Verity Sense', kind: 'ankle PPG', col: '#B98AFF', rgb: '185,138,255' },
    o2: { name: 'O2Ring', kind: 'finger pulse · 1 Hz native', col: '#FFB84D', rgb: '255,184,77' },
    /* THE FOREHEAD CORNER (owner ask #8914) is an ordinary corner. Owner ruling 2026-11-29: "muse is
       not supposed to be extra" — any three or more corners make one hat, and every chart draws every
       corner the hat solved, in the colour above. */
    forehead: { name: 'Muse S', kind: 'forehead optics', col: '#7FD8FF', rgb: '127,216,255' }
  };
  /* `DKEYS` is the classic triple: the beat reference, the pooled record and the H10 gate score these
     three only. `CORNERS` is every corner the page knows, in the worker's order. `cornersOf(real)` is
     the set THIS night solved, and every chart and hero iterates it (owner ruling 2026-11-29). */
  const DKEYS = ['h10', 'verity', 'o2'];
  const CORNERS = ['h10', 'verity', 'o2', 'forehead'];
  const cornersOf = (real) => (real && Array.isArray(real.corners) && real.corners.length ? real.corners : DKEYS);
  /* One pair per two corners, keyed `a|b` in CORNERS order (the worker's key). A pair line takes the
     FIRST device's colour and the SECOND device's dash, so one device reads one colour on every chart. */
  const DASH = { h10: [], verity: [6, 3], o2: [2, 3], forehead: [10, 3, 2, 3] };
  const SHORT = { h10: 'H10', verity: 'Verity', o2: 'O2Ring', forehead: 'Muse' };
  const pairsOf = (names) => {
    const out = [];
    for (let i = 0; i < names.length; i++)
      for (let j = i + 1; j < names.length; j++) out.push({ key: names[i] + '|' + names[j], a: names[i], b: names[j], label: SHORT[names[i]] + ' − ' + SHORT[names[j]] });
    return out;
  };
  const FLAG = '#FF6B7A',
    MUT = '#6e85a8',
    DIM = '#3d5070',
    GRIDC = 'rgba(30,45,66,0.6)';
  const rgba = (k, a) => 'rgba(' + DEV[k].rgb + ',' + a + ')';
  // ── literature anchors (author-time constants; display only — see header) ─────────────────
  /* NO LITERATURE MARK IS DRAWN. The one published HR error for these devices is the Verity's
     UPPER-ARM MAE (1.43 bpm, Schweizer & Gilgen-Ammann 2025). This Verity is worn on the left ankle
     (PAT-SENSOR-PLACEMENT-CORRECTION), so a diamond at that value compared two body sites and read as
     a check. The citation stays in the export and the reading note; the figure draws no value from it. */
  const LIT_NOTE = 'Verity upper-arm MAE 1.43 bpm (Schweizer & Gilgen-Ammann 2025, JMIR Cardio, doi:10.2196/67110) — a different body site from this ankle-worn Verity, so not drawn';
  const $ = (id) => document.getElementById(id);
  const f2 = (x) => (x == null ? '—' : x.toFixed(2));
  const pad2 = (n) => (n < 10 ? '0' : '') + n;
  const hmOf = (sec) => Math.floor(sec / 3600) + ' h ' + pad2(Math.floor((sec % 3600) / 60)) + ' min';
  // floating wall-clock read-back — getUTC* only (Clock Contract §5)
  const utcHM = (sec) => {
    const d = new Date(sec * 1000);
    return pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes());
  };
  const esc = (s) =>
    String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  function setStatus(kind, text) {
    const p = $('status');
    if (!p) return;
    p.className = 'status-pill ts-' + kind;
    p.textContent = text;
  }
  // ═══════════════════════════════════════════════════════════════════════════
  //  INGEST — the hat's classifier, VERBATIM (gated by capture-host
  //  test_the_tool_classifiers_accept_box_filenames, which reads this body as text)
  // ═══════════════════════════════════════════════════════════════════════════
  const NIGHTS = {};
  /* ── §∅ · THE VALIDITY COMPANION IS PAIRED BY NAME, NOT NIGHT-KEYED ──────────────────────────────
     Residue `2026-10-17-sample-parsers-called-without-their-sidecar`. The box writes
     `<base>RUNS.txt` beside a stream it blanked, and the parsers take those bytes as `opts.runsText`.
     A companion carries no sample rows, so the first-data-row night key cannot read one; its night is
     the night of the file it sits beside, which is what pairing by name says and nothing else can.
     The map is keyed by the companion's OWN filename and read once a corner's file is chosen, so a
     companion can never be paired with a stream the night did not select. */
  const COMPANIONS = new Map();
  const RUNS_NAME = /RUNS\.txt$/i;
  const companionOf = (file) => (file ? COMPANIONS.get(file.name.replace(/\.txt$/i, 'RUNS.txt')) || null : null);
  /* The seam file of a stream, by the same rule: `…_ECG.txt` has `…_ECGSEAMS.txt` beside it. */
  const SEAMS_NAME = /SEAMS\.txt$/i;
  const seamsOf = (file) => (file ? COMPANIONS.get(file.name.replace(/\.txt$/i, 'SEAMS.txt')) || null : null);

  /* TWO CAPTURE LAYOUTS, ONE RULE EACH — identical to sensor-trio-power-analysis.js: the phone app
     writes `Polar_H10_<id>_YYYYMMDD_HHMMSS_<KIND>.txt`, the capture host the same bytes with one
     14-digit run and `Wellue_O2Ring-S_<serial>_YYYYMMDDHHMMSS_SPO2.csv`; the stamp is
     `(\d{8})_?(\d{6})` so each role has ONE pattern, and the ring's box `_SPO2.csv` IS the 'o2' role.
     The ring's raw `_PPG.txt` has no regex on purpose: the hat reads the ring's PULSE from its CSV. */
  function classify(file) {
    const n = file.name;
    let mo;
    if ((mo = n.match(/^(?:O2Ring.*|Wellue_O2Ring-S_[0-9A-Za-z]+)_(\d{14})(?:_SPO2)?\.csv$/i))) return { role: 'o2', stamp: mo[1] };
    // the ring's RAW pleth is its preferred corner (156 beat markers, then PPGDSP feet); the CSV is the fallback
    if ((mo = n.match(/^Wellue_O2Ring-S_[0-9A-Za-z]+_(\d{14})_PPG\.txt$/i))) return { role: 'o2ppg', stamp: mo[1] };
    /* The H10 corner prefers the RAW _ECG.txt (Pan–Tompkins in the worker): the device _HR.txt is smoothed and
       under-states σ (CLAUDE.md §🎙️ honest-HR facts). _HR.txt stays the fallback for a night without the waveform. */
    if ((mo = n.match(/^Polar_H10_[0-9A-Za-zx]+_(\d{8})_?(\d{6})_([A-Z]+)\.txt$/i))) {
      const k = mo[3].toUpperCase();
      /* `_RR.txt` is the strap firmware's own beat intervals. It is not a corner: the worker pairs it with
         ECGDex's beats to build this night's beat reference, and measures every corner against that. */
      return k === 'HR' ? { role: 'h10', stamp: mo[1] + mo[2] } : k === 'ECG' ? { role: 'h10ecg', stamp: mo[1] + mo[2] } : k === 'RR' ? { role: 'h10rr', stamp: mo[1] + mo[2] } : null;
    }
    /* THE FOREHEAD CORNER. The Muse S Athena recorder writes one `_RAW.txt` of device frames, and the
       optical samples exist only inside them, so the role is keyed on the frame file and the worker
       decodes it. `RAWRUNS.txt` is its validity companion, and the pattern is the same one
       `pat-feasibility.js` classifies with, so one night's files read the same way on both pages. */
    if ((mo = n.match(/_(\d{8})_?(\d{6})_RAW\.txt$/i))) return /^Muse_/i.test(n) ? { role: 'forehead', stamp: mo[1] + mo[2] } : null;
    if ((mo = n.match(/_(\d{8})_?(\d{6})_RAWRUNS\.txt$/i))) return /^Muse_/i.test(n) ? { role: 'foreheadruns', stamp: mo[1] + mo[2] } : null;
    if ((mo = n.match(/^Polar_(?:Sense|VeritySense)_[0-9A-Za-zx]+_(\d{8})_?(\d{6})_([A-Z]+)\.txt$/i))) {
      const k = mo[3].toUpperCase(),
        role = k === 'PPG' ? 'verityPPG' : k === 'PPI' ? 'verityPPI' : k === 'HR' ? 'verityHR' : null;
      return role ? { role, stamp: mo[1] + mo[2] } : null;
    }
    return null;
  }
  // sessions starting before noon fold into the PREVIOUS evening's night (floating civil time)
  function nightKeyOf(stamp) {
    /* §2.7 — one refusal for the WHOLE stamp, before any field is read. `stampMs` range-checks all
       six components, so a key this function returns and the instant `stampMs` returns can never
       disagree about whether the stamp was real. §∅: an impossible stamp is null, never a date. */
    if (stampMs(stamp) == null) return null;
    const Y = +stamp.slice(0, 4),
      M = +stamp.slice(4, 6),
      D = +stamp.slice(6, 8),
      h = +stamp.slice(8, 10);
    let ms = Date.UTC(Y, M - 1, D);
    if (h < 12) ms -= 86400000;
    const d = new Date(ms);
    return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
  }
  /* THE NIGHT A FILE BELONGS TO COMES FROM ITS FIRST DATA ROW, NOT ITS NAME.
     Measured 2026-10-20 over 9853 corpus files this classifier accepts: 9738 carry a parseable row
     stamp, the median name-to-content error is 3.9 s, 74 files exceed 5 min and the worst sits
     18.71 h out. Eight of them cross the noon fold below, so the name alone indexed them one night
     early — the name is written when the file is offloaded, the row when the recording started.
     A file whose rows carry no stamp keeps the filename key and the ingest note says how many did,
     because a fallback nobody can see is the defect this replaces. */
  const ROW_SCAN_BYTES = 65536,
    ROW_SCAN_LINES = 400;
  // §2.7: Date.UTC rolls bad components onto a wrong instant, so every field is range-checked first
  /* §2.7 in `_ckMk`'s own order: the DATE round-trip, then the ISO end-of-day escape, then the TIME
     range. The order is load-bearing twice over. A bare `h > 23` guard rejects ISO-8601 `24:00:00`,
     which the Clock Contract names as the one legitimate overflow — so the escape must sit above the
     range check. And the round-trip cannot stand in for the range check: minute 99 rolls the HOUR and
     leaves the date alone, so `getUTCDate()` still matches and only the explicit bound refuses it. */
  function _mkTMs(Y, M, D, h, mi, se, ms) {
    se = se || 0;
    ms = ms || 0;
    const day0 = Date.UTC(Y, M - 1, D),
      dd = new Date(day0);
    if (dd.getUTCFullYear() !== Y || dd.getUTCMonth() !== M - 1 || dd.getUTCDate() !== D) return null;
    if (h === 24 && mi === 0 && se === 0 && ms === 0) return day0 + 86400000;
    if (h < 0 || h > 23 || mi < 0 || mi > 59 || se < 0 || se > 59 || ms < 0 || ms > 999) return null;
    return Date.UTC(Y, M - 1, D, h, mi, se, ms);
  }
  const _ISO_ROW = /(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?/,
    _RING_ROW = /(\d{2}):(\d{2}):(\d{2})\s+(\d{2})\/(\d{2})\/(\d{4})/;
  /* The ring's CSV writes `HH:MM:SS DD/MM/YYYY` and the same vendor also ships MM/DD/YYYY, so §3
     applies: a scanned row whose first date field exceeds 12 locks the order for the whole head,
     and an all-ambiguous head takes the contract's DMY default. Never `new Date(str)`. */
  function _rowTMs(text) {
    const lines = text.split(/\r?\n/, ROW_SCAN_LINES);
    let ringFirst = null,
      dmy = true;
    for (let i = 0; i < lines.length; i++) {
      const m = _RING_ROW.exec(lines[i]);
      if (!m) continue;
      if (ringFirst == null) ringFirst = m;
      if (+m[4] > 12) {
        dmy = true;
        break;
      }
      if (+m[5] > 12) {
        dmy = false;
        break;
      }
    }
    for (let i = 0; i < lines.length; i++) {
      const iso = _ISO_ROW.exec(lines[i]);
      if (iso) {
        const t = _mkTMs(+iso[1], +iso[2], +iso[3], +iso[4], +iso[5], +iso[6], +(iso[7] || 0));
        if (t != null) return t;
      }
    }
    if (ringFirst) {
      const D = dmy ? +ringFirst[4] : +ringFirst[5],
        M = dmy ? +ringFirst[5] : +ringFirst[4];
      return _mkTMs(+ringFirst[6], M, D, +ringFirst[1], +ringFirst[2], +ringFirst[3], 0);
    }
    return null;
  }
  async function firstRowTMs(file) {
    try {
      const blob = file.slice(0, ROW_SCAN_BYTES);
      const text = typeof blob.text === 'function' ? await blob.text() : null;
      return text == null ? null : _rowTMs(text);
    } catch (_e) {
      return null;
    }
  }
  // the same noon fold as nightKeyOf, over an instant instead of a 14-digit filename stamp
  function nightKeyOfMs(tMs) {
    const d = new Date(tMs);
    let ms = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    if (d.getUTCHours() < 12) ms -= 86400000;
    const b = new Date(ms);
    return b.getUTCFullYear() + '-' + String(b.getUTCMonth() + 1).padStart(2, '0') + '-' + String(b.getUTCDate()).padStart(2, '0');
  }
  function hashStr(s) {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
  }
  /* §2.7 — THE FILENAME STAMP GOES THROUGH THE SAME `_mkTMs` THE ROW PARSER ALREADY USES. The bare
     `Date.UTC` that stood here rolled an impossible stamp onto a real instant: measured on this
     shape, `20261332999999` reached 2027-02-05, `20260230000000` reached 2026-03-02 and
     `99999999999999` reached year 10007. This value is the key `resolveTriple` picks a companion by,
     so a fabricated instant mis-picks a file rather than declining to pick one. The validator sat in
     this file already and the parser beside it never called it, which is the whole defect.
     The length test is the §∅ leg: a short stamp would read its missing fields as zero. */
  function stampMs(s) {
    const t = String(s == null ? '' : s);
    if (!/^\d{14}$/.test(t)) return null;
    return _mkTMs(+t.slice(0, 4), +t.slice(4, 6), +t.slice(6, 8), +t.slice(8, 10), +t.slice(10, 12), +t.slice(12, 14), 0);
  }
  // the trio sessions that are CONTEMPORANEOUS, anchored on the O2Ring start (as the power tool)
  function resolveTriple(nt) {
    const C = nt.cand || {},
      largest = (a) => (a && a.length ? a.reduce((b, x) => (x.size > b.size ? x : b)) : null);
    const o2 = largest(C.o2),
      o2p = largest(C.o2ppg),
      anchor = o2 || o2p;
    nt.o2 = o2 ? o2.file : null;
    nt.startMs = anchor ? anchor.ms : null;
    const nearest = (a) => {
      if (!a || !a.length) return null;
      if (nt.startMs == null) return largest(a);
      return a.reduce((b, x) => (Math.abs(x.ms - nt.startMs) < Math.abs(b.ms - nt.startMs) ? x : b));
    };
    const he = nearest(C.h10ecg),
      h = nearest(C.h10),
      vppg = nearest(C.verityPPG),
      vppi = nearest(C.verityPPI),
      vhr = nearest(C.verityHR);
    nt.h10 = h ? h.file : null;
    nt.h10ecg = he ? he.file : null;
    /* The firmware RR must come from the SAME recording as the ECG it is paired with, so it is chosen
       nearest the ECG's start, not the night's anchor. */
    const rrs = C.h10rr || [];
    const hr = he && rrs.length ? rrs.reduce((b, x) => (Math.abs(x.ms - he.ms) < Math.abs(b.ms - he.ms) ? x : b)) : null;
    nt.h10rr = hr ? hr.file : null;
    const op = nearest(C.o2ppg);
    nt.o2ppg = op ? op.file : null;
    nt.verityPPG = vppg ? vppg.file : null;
    nt.verityPPI = vppi ? vppi.file : null;
    nt.verityHR = vhr ? vhr.file : null;
    /* ∅ THE FOREHEAD IS ONE CORNER AMONG FOUR. A night with no Muse file is the three-corner night it
       always was (#8914, acceptance 1); a night with one counts it toward the three `eligible` needs
       (owner ruling 2026-11-29). The forehead stream is picked nearest the night's anchor, like every
       other companion stream. */
    const fore = nearest(C.forehead);
    nt.forehead = fore ? fore.file : null;
    nt.o2ppgRuns = companionOf(nt.o2ppg);
    nt.o2ppgSeams = seamsOf(nt.o2ppg);
    nt.h10ecgRuns = companionOf(nt.h10ecg);
    nt.h10ecgSeams = seamsOf(nt.h10ecg);
    nt.verityPPGRuns = companionOf(nt.verityPPG);
    nt.verityPPGSeams = seamsOf(nt.verityPPG);
    /* The Muse companion needs NO new lookup. `companionOf` derives `<base>RUNS.txt` from a chosen
       stream's own name, and the headband's companion is `…_RAWRUNS.txt` beside `…_RAW.txt`, which is
       that derivation exactly. The `foreheadruns` role above exists only so the ingest does not
       drop the file before it reaches `COMPANIONS`: an unclassified file never gets that far. */
    nt.foreheadRuns = companionOf(nt.forehead);
    nt.foreheadSeams = seamsOf(nt.forehead);
  }
  /* A NIGHT IS ELIGIBLE WITH ANY THREE CORNERS (owner ruling 2026-11-29). The forehead counts like any
     other corner; the hat needs three streams, never a particular three. */
  const cornerFiles = (nt) => ({
    h10: !!(nt.h10ecg || nt.h10),
    verity: !!(nt.verityPPG || nt.verityPPI || nt.verityHR),
    o2: !!(nt.o2ppg || nt.o2),
    forehead: !!nt.forehead
  });
  const eligible = (nt) => CORNERS.filter((k) => cornerFiles(nt)[k]).length >= 3;
  const verSrc = (nt) => (nt.verityPPG ? 'PPG' : nt.verityPPI ? 'PPI' : nt.verityHR ? 'HR' : '—');
  let SELECTED = null;
  async function ingestFiles(list) {
    let keyedByName = 0,
      impossibleStamp = 0;
    for (let i = 0; i < list.length; i++) {
      const f = list[i];
      /* The validity companion comes first: `classify` gives it no role, so a role test above this
         line drops each one and the corner reads as fully valid (∅). */
      if (RUNS_NAME.test(f.name) || SEAMS_NAME.test(f.name)) {
        COMPANIONS.set(f.name, f);
        continue;
      }
      const c = classify(f);
      if (!c) continue;
      const rowMs = await firstRowTMs(f);
      if (rowMs == null) keyedByName++;
      /* §∅ — a file whose NAME carries an impossible stamp and whose ROWS carry none is not indexed,
         and the note below says how many were dropped. Bucketing it under a rolled date would file a
         real capture on a night it never happened, which is worse than leaving it out loudly. */
      const nk = rowMs == null ? nightKeyOf(c.stamp) : nightKeyOfMs(rowMs);
      if (nk == null) {
        impossibleStamp++;
        continue;
      }
      const nt = NIGHTS[nk] || (NIGHTS[nk] = { key: nk, cand: {} });
      (nt.cand[c.role] || (nt.cand[c.role] = [])).push({
        file: f,
        ms: rowMs == null ? stampMs(c.stamp) : rowMs,
        stampSource: rowMs == null ? 'filename' : 'first-row',
        size: f.size
      });
    }
    Object.keys(NIGHTS).forEach((k) => resolveTriple(NIGHTS[k]));
    const elig = Object.keys(NIGHTS)
      .filter((k) => eligible(NIGHTS[k]))
      .sort();
    if (!SELECTED || !NIGHTS[SELECTED] || !eligible(NIGHTS[SELECTED])) SELECTED = elig.length ? elig[elig.length - 1] : null;
    renderNightNav();
    const note = $('ingestNote');
    if (note)
      note.textContent =
        Object.keys(NIGHTS).length +
        ' night(s) indexed from ' +
        list.length +
        ' file(s) · ' +
        elig.length +
        ' eligible' +
        (keyedByName ? ' · ' + keyedByName + ' keyed by filename (no row stamp)' : '') +
        (impossibleStamp ? ' · ' + impossibleStamp + ' not indexed (impossible filename stamp)' : '');
    // one eligible night is the landing case: solve it without a click
    if (elig.length === 1 && !RUNNING) solve(NIGHTS[elig[0]]);
    else if (elig.length > 1 && !RUNNING) setStatus('idle', 'pick a night in the sidebar, then Solve');
  }
  function renderNightNav() {
    const nav = $('nightNav');
    if (!nav) return;
    nav.innerHTML = '';
    const keys = Object.keys(NIGHTS).sort();
    let elig = 0;
    if (!keys.length) nav.innerHTML = '<div class="sb-item ts-dim">no night loaded</div>';
    keys.forEach((k) => {
      const nt = NIGHTS[k],
        ok = eligible(nt);
      if (ok) elig++;
      const el = document.createElement('div');
      el.className = 'sb-item' + (SELECTED === k ? ' active' : '') + (ok ? '' : ' ts-dim');
      el.setAttribute('data-k', k);
      el.title = ok
        ? [
            nt.o2ppg || nt.o2 ? 'O2Ring ' + (nt.o2ppg ? 'PPG' : 'CSV') : null,
            nt.h10ecg || nt.h10 ? 'H10 ' + (nt.h10ecg ? 'ECG' : 'HR') + (nt.h10rr ? ' + RR' : '') : null,
            nt.verityPPG || nt.verityPPI || nt.verityHR ? 'Verity ' + verSrc(nt) : null,
            nt.forehead ? 'Muse forehead' : null
          ]
            .filter(Boolean)
            .join(' · ')
        : 'ineligible — needs three of: an O2Ring CSV, an H10 ECG or HR, a Verity stream, a Muse _RAW.txt';
      el.innerHTML = '<span class="ts-nk">' + esc(k) + '</span><span class="ts-nres" id="nres-' + esc(k) + '">' + (ok ? 'ready' : 'ineligible') + '</span>';
      nav.appendChild(el);
    });
    const tag = $('nightTag');
    if (tag) tag.textContent = keys.length ? keys.length + ' night' + (keys.length > 1 ? 's' : '') + ' · ' + elig + ' eligible' : 'no night';
    // enabled whenever a night can be solved. It STAYS enabled during a run (the click is then a no-op):
    // the monitor's openNight waits for this button to enable and presses it, and a button disabled by
    // an auto-started solve would read to the monitor as "no eligible night" — a false report.
    const pb = $('procBtn');
    if (pb) pb.disabled = elig === 0;
  }
  // ═══════════════════════════════════════════════════════════════════════════
  //  WORKER — one realm; realNight (wantSeries) then nightDerive
  // ═══════════════════════════════════════════════════════════════════════════
  const pend = new Map();
  let seq = 1,
    pool = [],
    _progHook = null;
  function bootPool(K) {
    pool = [];
    const readies = [];
    for (let i = 0; i < K; i++) {
      (function () {
        let w;
        try {
          w = new Worker('sensor-trio-worker.js');
        } catch (_e) {
          return; // no worker here (file:// in a locked-down browser) — the pool stays short, solve() reports it
        }
        const rec = { w: w, ready: false, _res: null };
        pool.push(rec);
        readies.push(
          new Promise((res) => {
            rec._res = res;
          })
        );
        w.onmessage = (ev) => {
          const m = ev.data || {};
          if (m.type === 'ready') {
            rec.ready = true;
            if (rec._res) {
              rec._res();
              rec._res = null;
            }
            return;
          }
          if (m.type === 'progress') {
            if (_progHook) _progHook(m);
            return;
          }
          if (m.type === 'done') {
            const p = pend.get(m.reqId);
            if (p) {
              pend.delete(m.reqId);
              p(m);
            }
          }
        };
        w.onerror = () => {
          if (rec._res) {
            rec._res();
            rec._res = null;
          }
        };
        w.postMessage({ type: 'init' });
      })();
    }
    return Promise.race([Promise.all(readies), new Promise((r) => setTimeout(r, 8000))]);
  }
  function runJob(rec, job) {
    return new Promise((resolve) => {
      const id = seq++;
      pend.set(id, resolve);
      rec.w.postMessage(Object.assign({ type: 'job', reqId: id }, job));
      setTimeout(() => {
        if (pend.has(id)) {
          pend.delete(id);
          resolve({ error: 'timeout' });
        }
      }, job.timeoutMs || 300000);
    });
  }
  // ═══════════════════════════════════════════════════════════════════════════
  //  SOLVE one night
  // ═══════════════════════════════════════════════════════════════════════════
  const RESULT = { night: null, real: null, derive: null };
  window.TRIO_NIGHT = RESULT;
  let RUNNING = false;
  async function solve(nt) {
    if (RUNNING || !nt || !eligible(nt)) return;
    RUNNING = true;
    SELECTED = nt.key;
    renderNightNav();
    const rc = $('nres-' + nt.key);
    if (rc) rc.textContent = 'solving…';
    const pb = $('procBtn');
    if (pb) pb.textContent = 'Solving…';
    setStatus('run', nt.key + ' · booting worker');
    if (!pool.length) await bootPool(1);
    const rec = pool.find((r) => r.ready);
    if (!rec) {
      finish(nt, { skip: true, reason: 'no worker realm available (a blob worker was refused)' }, null);
      return;
    }
    _progHook = (mm) => setStatus('run', nt.key + ' · ' + mm.phase);
    const r = await runJob(rec, {
      kind: 'realNight',
      wantSeries: true,
      timeoutMs: 1200000,
      label: nt.key,
      seed: hashStr(nt.key),
      /* RAW WAVEFORMS FIRST. The worker takes the Verity's _PPI.txt before its _PPG.txt when both are given, and the
         PPI rows carry the phone's RECEIVE time in batches (`Phone Data RX timestamp`), so its per-second HR map
         holds only the seconds a batch arrived: on 2026-09-25 that cut a 7.1 h night to 4483 aligned seconds
         (1 h 14 min). The PPI is sent only when there is no PPG; the raw ECG goes as `h10ecg`. */
      files: {
        o2: nt.o2 || null,
        o2ppg: nt.o2ppg || null,
        h10: nt.h10 || null,
        h10ecg: nt.h10ecg || null,
        h10rr: nt.h10rr || null,
        verityPPG: nt.verityPPG || null,
        verityPPI: nt.verityPPG ? null : nt.verityPPI || null,
        verityHR: nt.verityHR || null,
        /* the validity companions, each paired by name to the file above it */
        o2ppgRuns: nt.o2ppgRuns || null,
        o2ppgSeams: nt.o2ppgSeams || null,
        h10ecgRuns: nt.h10ecgRuns || null,
        h10ecgSeams: nt.h10ecgSeams || null,
        verityPPGRuns: nt.verityPPGRuns || null,
        verityPPGSeams: nt.verityPPGSeams || null,
        /* the forehead stream and its own companion — absent on a night with no Muse file, where the
           worker names the corner in `absent` and the hero says so rather than staying blank */
        forehead: nt.forehead || null,
        foreheadRuns: nt.foreheadRuns || null,
        foreheadSeams: nt.foreheadSeams || null
      }
    });
    const real = (r && r.real) || { skip: true, reason: (r && r.error) || 'no result' };
    if (real.skip) {
      finish(nt, real, null);
      return;
    }
    setStatus('run', nt.key + ' · bootstrap CI · running hat · minute bins');
    const d = await runJob(rec, {
      kind: 'nightDerive',
      timeoutMs: 600000,
      seed: hashStr(nt.key),
      keys: real.keys,
      names: cornersOf(real),
      series: real.series,
      confs: real.confs,
      stepSec: 300,
      B: 400
    });
    const derive =
      d && d.ci
        ? { ci: d.ci, running: d.running || [], pairSd: d.pairSd || null, conf: d.conf || null, minute: d.minute || null, tau: d.tau || null, boot: d.boot || null }
        : { ci: null, running: [], pairSd: null, conf: null, minute: null, tau: null, boot: null, reason: deriveReason(d) };
    // keep each corner's CI consistent with its (possibly nulled) point estimate — as runRealNight does
    finish(nt, real, gateDerive(real, derive, cornersOf(real)));
  }
  /* ∅ A refused or timed-out derive job leaves no CI, no running hat and no minute bins. The page says
     why, because an empty interval alone reads as a night that nobody computed. */
  function deriveReason(d) {
    if (!d) return 'the worker gave no result';
    if (d.error === 'timeout') return 'the interval job ran out of time';
    return d.error ? String(d.error).replace(/^nightDerive: /, '') : 'the job gave no interval';
  }
  const deriveTail = (derive) => (derive && derive.reason ? ' — ' + derive.reason : '');
  function finish(nt, real, derive) {
    RESULT.night = nt.key;
    RESULT.real = real;
    RESULT.derive = derive;
    _progHook = null;
    RUNNING = false;
    const pb = $('procBtn');
    if (pb) pb.textContent = 'Solve the hat';
    const rc = $('nres-' + nt.key);
    if (real.skip) {
      if (rc) {
        rc.textContent = 'not solved';
        rc.style.color = FLAG;
      }
      setStatus('bad', nt.key + ' · not solved');
      renderSkip(nt, real);
      return;
    }
    if (rc) {
      /* The row leads with the SAME number as the corner cards (hero): the σ measured against this night's beat
         reference when it is there, else the hat's σ̂ — with that number's own badge and symbol. Before, the row
         always printed σ̂ under a plain "σ" while the cards led with the measured σ, so one night read two ways. */
      const R = refOf(real);
      const NM = cornersOf(real);
      const useMeas = rowIsMeasured(R, DKEYS);
      const gatedTxt = real.h10Unreliable ? ' · H10 nulled: ' + real.h10Fault : '';
      /* The measured σ covers the classic triple only, so a fourth corner keeps its hat σ̂ in the row. */
      const sg = (k) => (useMeas && DKEYS.indexOf(k) >= 0 ? R.sigma[k] : real.sigma[k]);
      rc.innerHTML = evb(useMeas ? 'refNight' : 'hat') + ' ' + esc((useMeas ? 'σ ' : 'σ̂ ') + NM.map((k) => f2(sg(k))).join(' / '));
      const rhRow = refHatText(R, DKEYS, f2);
      rc.title =
        NM.map((k) => SHORT[k]).join(' / ') +
        (useMeas
          ? ' · σ measured against the beat reference · the hat over the ' + NM.length + '-way overlap said ' + NM.map((k) => f2(real.sigma[k])).join(' / ') + (rhRow ? ' · ' + rhRow : '')
          : ' · σ̂ from the ' + NM.length + '-cornered hat — ' + (R ? 'the beat reference did not measure every corner' : 'no beat reference on this night')) +
        gatedTxt;
      rc.style.color = '';
    }
    setStatus('ok', nt.key + ' · solved · ' + hmOf(real.n) + ' overlap' + (derive && derive.reason ? ' · no CI' + deriveTail(derive) : ''));
    renderAll(nt, real, derive);
    ['dlSeries', 'dlDiff', 'dlSigma', 'dlRun', 'dlJson'].forEach((id) => {
      if ($(id)) $(id).disabled = false;
    });
  }
  // ═══════════════════════════════════════════════════════════════════════════
  //  RENDER — ans-design surfaces, hrvdex-chart canvases, hand-authored SVG
  // ═══════════════════════════════════════════════════════════════════════════
  const CARDS = ['cSeries', 'cSigma', 'cDiff', 'cRun', 'cTau', 'cTri'];
  /* ── TRUST BADGES (CLAUDE.md §🎫) — this page's grades and why. HR series take their node registries' grade
     (ECGDex/PpgDex/OxyDex `hr`/`meanHr`: measured). A difference, a correlation or an overlap is arithmetic on
     those series → measured. σ̂ and everything derived from the hat assume independent corner errors and are not
     validated against a reference here → experimental. A gate verdict is the suite's own rule → experimental. */
  const EV = {
    hrEcg: ['measured', 'heart rate direct from detected R-peaks (ECGDex registry `hr`)'],
    hrPpg: ['measured', 'heart rate direct from pulse-peak intervals (PpgDex registry `hr`)'],
    hrO2: ['measured', 'direct pulse reading (OxyDex registry `meanHr`)'],
    diff: ['measured', 'pairwise difference of two measured HR series on the aligned grid'],
    corr: ['measured', 'Pearson r of two measured HR series on the aligned grid'],
    count: ['measured', 'seconds on the aligned grid where every corner overlaps — a count'],
    source: ['measured', 'which file each corner was read from, and the polarity condition the Verity channel set was read under — facts about the inputs'],
    hat: ['experimental', 'three-cornered hat σ̂ — assumes independent corner errors; not validated against a reference'],
    /* The SAME estimator as `hat`, restricted to the beat reference's own seconds, so a reader can hold
       it against the measured σ beside it. One assumption, one grade. */
    hatRef: ['experimental', 'three-cornered hat σ̂ over the beat reference’s own seconds — the same unvalidated estimator, restricted to the seconds the measured σ beside it covers'],
    tau: ['experimental', 'the same hat re-solved on τ-second means of the three series — the same unvalidated estimator, at a coarser time scale'],
    boot: [
      'experimental',
      "bootstrap block length from the integrated autocorrelation time of the hat's three difference series — an estimate of the series' memory, truncated at its first non-positive lag"
    ],
    refNight: [
      'measured',
      'σ of this corner against THIS night’s beat reference — the intervals on which ECGDex and the H10 firmware agree within 8 ms (trio-reference.js). For the H10 a lower bound, because the reference is built from its own beats'
    ],
    tchHat: ['experimental', 'median hat σ̂ over the published record’s nights — the same unvalidated estimator, pooled'],
    tchTrue: [
      'measured',
      'median σ of each corner against a two-detector firmware-RR reference over the published record’s nights (tools/tch-firmware-reference.mjs) — for the H10 a lower bound, because the reference is built from its own detections'
    ],
    clockStep: ['experimental', 'the lag between the heart rates of the devices, before and after each 5 min border — tested on made-up nights only'],
    gate: ['experimental', "the suite's own corner gates (Verity harmonic, H10 lead) — a rule, not a measurement"],
    consFlag: [
      'measured',
      'the seconds a solve scores that this night’s beat reference never scored — our ECG beat and the H10 firmware RR disagree beyond 8 ms there, which is the test `trio-reference.js consensusPairs` applies. A count over the night’s own key sets, never a figure the hat produced'
    ],
    gateEv: ['measured', 'median Verity HR ÷ median H10 HR over the aligned grid — a ratio of two measured medians, which is the number the Verity harmonic gate ruled on'],
    rhoCrit: ['experimental', 'the error correlation at which a corner of this hat collapses to zero — a property of this solve, derived from the same unvalidated σ̂'],
    rhoSens: ['experimental', "how fast a corner's σ̂ moves per 0.01 of error correlation, at ρ = 0 — a derivative of the same unvalidated estimator"],
    rhoNeed: ['experimental', 'the precision to which ρ would have to be known to pin a corner σ̂ to ±0.1 bpm — a requirement, not a measurement of ρ'],
    /* THE FOUR-CORNER PANEL (#8914). Every number it draws is `experimental`, and for a REASON that is
       stronger than the three-corner hat's: the fourth corner is a THIRD OPTICAL corner, so the
       independence the hat assumes is weaker here, not better supported. */
    /* The axis status is a fact about the INPUT, like `source` above: what the clock spine read over
       this stream's row anchors and what it applied. It is not an estimate of the body, so it takes
       the same `measured` grade the other input facts take. */
    axis: [
      'measured',
      'the host-disciplined clock axis the forehead stream was placed under — what DexClock read over its row anchors and what parsePPG applied; a drawn device column publishes no rate by design, so the figure beside it is reportable and never spendable'
    ],
    four: [
      'experimental',
      'σ̂ per corner from the N-cornered hat over every corner the night carried — least squares on the pairwise variances, and it assumes independent corner errors, which optical sites share'
    ],
    fourPair: ['experimental', 'the measured variance of each pair’s per-second HR difference, on the seconds all solved corners share — the hat’s own input'],
    fourSub: ['experimental', 'the classic three-cornered hat on each triple of the solved corners, all on the same seconds — their spread IS the coupling between corners'],
    fourResid: [
      'experimental',
      'the least-squares residual of the N-corner fit — N(N−1)/2 equations over N unknowns, and this is the only reading that says whether the night fits the model at all. It is zero by construction at three corners, and it does NOT test independence'
    ],
    rhoRef: [
      'measured',
      'error correlation measured against a two-detector consensus over ' +
        ((typeof window !== 'undefined' && window.TCH_REFERENCE_RECORD && window.TCH_REFERENCE_RECORD.claims.nightsScored + ' nights') || 'a population the record did not state') +
        ' (tools/tch-firmware-reference.mjs) — pooled, external to this night'
    ]
  };
  const evb = (k) => (window.MetricRegistry && window.MetricRegistry.badge ? window.MetricRegistry.badge(EV[k][0], EV[k][1]) : '');
  function corner(host, key) {
    if (!host) return;
    host.style.position = 'relative';
    let c = host.querySelector(':scope > .ev-corner');
    if (!c) {
      c = document.createElement('span');
      c.className = 'ev-corner';
      host.appendChild(c);
    }
    c.innerHTML = evb(key);
  }
  // a chart caption is not a badge site — the SERIES is (CLAUDE.md §🎫): one strip per figure, a badge before each series
  function seriesBadges(cardId, items) {
    const card = $(cardId);
    if (!card) return;
    let strip = card.querySelector('.ts-evser');
    if (!strip) {
      strip = document.createElement('div');
      strip.className = 'ts-evser';
      const p = card.querySelector('p') || card.querySelector('h4');
      if (p && p.nextSibling) card.insertBefore(strip, p.nextSibling);
      else card.appendChild(strip);
    }
    strip.innerHTML = items.map((it) => '<span class="ts-evitem">' + evb(it[0]) + ' ' + it[1] + '</span>').join('');
  }
  /* THE SERIES STRIPS NAME THE CORNERS THIS NIGHT SOLVED, so a legend never claims a device the chart
     does not draw. Before a solve they name the classic triple. */
  const HR_EV = { h10: ['hrEcg', 'Polar H10 HR'], verity: ['hrPpg', 'Verity Sense HR'], o2: ['hrO2', 'O2Ring HR'], forehead: ['hrPpg', 'Muse S forehead HR'] };
  function badgeAll(real) {
    const NM = cornersOf(real);
    for (const k of CORNERS) corner($('hero-' + k + '-val') && $('hero-' + k + '-val').parentElement, 'hat');
    corner($('kOverlap'), 'count');
    corner($('kMethod'), 'hat');
    corner($('kGate'), 'gate');
    corner($('kClock'), 'clockStep');
    corner($('kSource'), 'source');
    corner($('kSum'), 'hat');
    corner($('kR'), 'corr');
    seriesBadges(
      'cSeries',
      NM.map((k) => HR_EV[k])
    );
    seriesBadges('cSigma', [
      ['hat', 'σ̂ per corner, with its bootstrap CI'],
      ['boot', 'block length'],
      ['tchHat', 'pooled hat median (dashed)'],
      ['tchTrue', 'pooled reference σ (solid)']
    ]);
    seriesBadges('cTau', [['tau', 'σ̂ per corner at each averaging time']]);
    seriesBadges(
      'cDiff',
      pairsOf(NM).map((p) => ['diff', p.label])
    );
    seriesBadges('cRun', [['hat', 'running σ̂ per corner']]);
    seriesBadges('cTri', [
      ['corr', 'pairwise r (edges)'],
      ['hat', 'σ̂ (vertices)']
    ]);
  }
  function setEmpty(cardId, text, warn) {
    const c = $(cardId);
    if (!c) return;
    c.classList.remove('ts-filled');
    const e = c.querySelector('.ts-empty');
    if (e) {
      e.textContent = text;
      e.classList.toggle('ts-warn', !!warn);
    }
  }
  function fillCard(cardId) {
    const c = $(cardId);
    if (c) c.classList.add('ts-filled');
  }
  function kpi(id, val, sub, state) {
    const el = $(id);
    if (!el) return;
    el.className = 'kpi' + (state ? ' ' + state : '');
    const v = el.querySelector('.kpi-val'),
      s = el.querySelector('.kpi-sub');
    if (v) v.textContent = val;
    if (s) s.textContent = sub || '';
  }
  /* ── THE CORNER-GATE VERDICT GETS THE NUMBER IT RULED ON ─────────────────────────────────────────────
     Row 2026-09-27-verity-gate-verdict-has-no-number-behind-it: this card said "both gates ok" on a solved
     night and `Verity: harmonic-double` on a skipped one, and neither line carried the quantity the gate
     read. `kpi()` writes `textContent`, so no badge span can ride in the value or the sub-line — the gate
     KPI carries a third element for this.
     🔴 TWO GRADES MEET IN ONE CARD AND THEY ARE NOT THE SAME CLAIM. The VERDICT is this suite's own rule
     (`gate`, experimental); the RATIO it ruled on is arithmetic over two measured HR medians (`gateEv`,
     measured). One badge on the card would publish the weaker grade over a measured number, or the
     stronger one over a rule. */
  /* ── THE POLARITY CONDITION THE VERITY CORNER WAS READ UNDER (CLAUDE.md §∅) ───────────────────────
     Row 2026-11-05-the-two-bundle-workers-still-discard-the-polarity-return: the worker ran
     `applyConsensusPolarity` over the three Verity LEDs and threw the return away, so this page drew a
     σ̂ without being able to say whether a channel behind it had been re-detected upside down. The
     stamp now rides the payload and lands under `kSource`, which is this page's statement about its
     inputs, so it inherits that card's `source` badge rather than asking for one of its own (§🎫).
     🔴 EACH SHAPE GETS ITS OWN SENTENCE BECAUSE THE SHAPE NAME ALONE MISLEADS. A bare `tie` beside
     "nothing corrected" reads as agreement, and it is the opposite: the pass abstains on a 1-1 split
     exactly as it abstains on a unanimous set, and returns 0 from both. `unanimous` is the only shape
     that means the channels agreed.
     The vocabulary is `consensus-dissent.js` SHAPES, and `pat-feasibility.js` holds the other copy of
     this table. Neither page loads that module, so the suite pins both key sets against the core's
     list: a renamed shape reds there rather than falling through to a blank line here. */
  /* PURE, so a planted stamp is testable with no DOM — the `gateRatioText` precedent below. */
  const POL_TEXT = {
    /* EVX-1 (Shrike 355 A1) · an LED that never oriented took no part in the agreement, so the
       sentence counts the LEDs that signed and names the rest. */
    unanimous: (pol) =>
      pol.signed != null && pol.signed < pol.channels
        ? pol.signed + ' of ' + pol.channels + ' LEDs signed and agree, ' + (pol.channels - pol.signed) + ' never oriented — nothing corrected'
        : pol.channels + ' LEDs unanimous — nothing corrected',
    majority: (pol) => pol.channels + '-LED majority overruled ' + pol.corrected + ' channel' + (pol.corrected === 1 ? '' : 's') + ' [' + pol.dissenters.join(',') + ']',
    tie: (pol) => pol.channels + '-LED tie — nothing corrected, and a tie is not agreement',
    unsigned: () => 'no channel carried a sign — nothing corrected',
    alone: (pol) => (pol && pol.signed === 1 && pol.channels > 1 ? 'one of ' + pol.channels + ' LEDs signed — nobody to agree with' : 'one channel — nobody to agree with')
  };
  /* ∅ Which Verity source refused before the named one won, and how many device intervals fell out because
     their blocker flag was not readable. Empty when neither happened. */
  function veritySourceNote(real) {
    const bits = [];
    if (real.sourceRefused && real.sourceRefused.length) bits.push('refused first: ' + real.sourceRefused.join('; '));
    if (real.unknownBlocker > 0) bits.push(real.unknownBlocker + ' device interval(s) dropped, blocker flag not readable');
    return bits.length ? ' · ' + bits.join(' · ') : '';
  }
  function polarityText(pol) {
    /* ∅ No stamp is not agreement: a PPI or device-HR corner never met a channel set, and a result
       produced before the worker recorded a stamp says so rather than reading as unanimous. */
    if (!pol || !pol.shape) return 'Verity polarity: not read';
    const f = POL_TEXT[pol.shape];
    return 'Verity polarity: ' + (f ? f(pol) : 'unrecognised shape ' + String(pol.shape));
  }
  /* PURE, so the §∅ branch is testable with no DOM — the `verityFailureClass` precedent in the worker. */
  function gateRatioText(hrRatio) {
    return hrRatio == null || !isFinite(hrRatio) ? null : 'HR\u00d7' + hrRatio.toFixed(2) + ' vs ECG — median Verity / median H10';
  }
  /* ── THE CONSENSUS FLAG, BESIDE THE GATE IT COMPLETES (row
     `2026-11-26-the-chest-fault-flag-misses-the-seconds-that-carry-the-over-read`) ───────────────
     The card states the two corner gates, and on all 11 four-corner nights of the archive both read
     ok, so the card said "both gates ok" and stopped there. The seconds that carry a median 87 % of
     the chest excess are the seconds the beat reference never scored (#9332) — restricting the solve
     to the reference's own key set drops the median chest ratio from 3.84 to 1.32 — and no surface
     marked them. This line marks them, and it states the population beside the share.
     The count comes from the worker's `consensusShare`, which keys on the beat consensus
     (`trio-reference.js consensusPairs`) and on nothing the hat produced, so this line reports a
     fact about the beats rather than about the sigma beside it. The headline sigma does not move
     (board #8984, decision 1).
     PURE, so both branches are testable with no DOM — the `gateRatioText` precedent above.
     ∅ TWO ABSENCES, TWO SENTENCES. A night with no beat reference scored NO second, and a night
     whose reference scored every second reads a measured 0 %. One "0 %" for both would claim the
     reference covered a key set it never saw. */
  function consensusFlagText(reference) {
    const c = reference && reference.ok ? reference.consensus : null;
    if (!c || !c.three)
      return {
        item: null,
        reason: 'no consensus flag: ' + ((c && c.reason) || (reference && reference.reason) || 'the night carried no beat reference, so no second is marked or unmarked')
      };
    const one = (w, g) => g.unmarked + ' of ' + g.seconds + ' ' + w + ' s unmarked (' + (100 * g.share).toFixed(1) + ' %)';
    return {
      item:
        one('three-way', c.three) +
        ' · ' +
        (c.four ? one('four-way', c.four) : 'no four-way key set — ' + c.fourReason) +
        ' · our ECG beat and the H10 firmware RR disagree beyond ' +
        c.agreeMs +
        ' ms there',
      reason: null
    };
  }
  /* The check as the download has it. `read` and `readBy` are parts of 1, and the names with S are seconds. */
  function clockStepOut(c) {
    if (!c) return null;
    return { state: c.state, read: c.read, readBy: c.readBy, moveS: c.moveS, moved: c.moved, limitS: c.limitS, rangeS: c.rangeS, doubtS: c.doubtS };
  }
  /* The clock step check in the words of the worker. A night that stopped before the check has a dash. */
  function clockCard(real) {
    const t = real && real.clockText;
    kpi('kClock', t ? t.val : '—', t ? t.sub : 'the night stopped before the check', t ? t.tone : '');
  }
  function gateEvidence(real) {
    const txt = gateRatioText(real && real.hrRatio);
    /* THE BADGE RIDES THE PAGE'S EXISTING INLINE-BADGE HELPER rather than a sink of its own.
       `seriesBadges` already writes `MetricRegistry.badge()` output before each item label, which is
       §🎫's inline placement, and `verify:xss-sink` fails any NEW `innerHTML` line whose right-hand
       side still carries an identifier after the escapers and literals are stripped — `evb` is one, and
       it has to be, because it returns MARKUP. So the card's verdict keeps the corner badge
       (`corner($('kGate'), 'gate')`) and the ratio gets the inline one: two grades, two placements, one
       sink, one escaper. An empty item list CLEARS the strip, so a night that loses its ratio does not
       keep the previous night's number. */
    const cons = consensusFlagText(real && real.reference);
    seriesBadges('kGate', [txt ? ['gateEv', txt] : null, cons.item ? ['consFlag', cons.item] : null].filter(Boolean));
    const el = $('kGateEv');
    if (!el) return;
    /* §∅ — an absent ratio renders its REASON, with no number and no measured badge. The gate still ruled
       there, so the absence is what the card has to show: a `1.00` would manufacture the agreement the
       verdict claims, and a `0.00` would manufacture a disagreement. `textContent`, so this line is not a
       sink either. */
    el.textContent = [
      txt
        ? ''
        : real && real.failure === 'clock-step'
          ? 'no HR ratio — a clock step stopped the night before this gate'
          : 'no HR ratio — the H10 median was not positive, so the gate ruled on no number',
      cons.reason || ''
    ]
      .filter(Boolean)
      .join(' · ');
  }
  /* ── WHAT THE REFERENCE SAYS ABOUT EACH HERO — COMPOSED FROM THE PUBLISHED RECORD, NEVER TYPED ──────
     `codegen/generated/tch-reference-record.js` (generated by tools/tch-reference-record.mjs from the record under
     analysis/published-numbers/) is inlined ahead of this file by tools/build-analysis.mjs. Every pooled
     figure below — the night count, the dates, the σ, the band counts, ρ — is read from it, because the
     numbers move with each run and a typed sentence outlives the run that justified it: that is defect 1
     of TCH-REFERENCE-POPULATIONS §2, where this card kept quoting a night count the reference had
     already outgrown — for three weeks, with every gate green. The record is the HOST axis, which is what this page computes (ECGDex and
     PpgDex already add DexClock.hostAxis correctionAt to the device counter).
     NO FALLBACK (CLAUDE.md §∅): with no record the note REFUSES and says so. A stale number that reads
     as current is worse than a visible absence. */
  const TCHREC = (typeof window !== 'undefined' && window.TCH_REFERENCE_RECORD) || null;
  const TCHAX = (TCHREC && TCHREC.axes && TCHREC.axes.host) || null;
  const TCHALL = (TCHAX && TCHAX.populations && TCHAX.populations.all) || null;
  const TCHSOLID = (TCHAX && TCHAX.populations && TCHAX.populations.solid) || null;
  const TCHMED = (TCHALL && TCHALL.result && TCHALL.result.medians) || null;
  const TCHCLAIMS = (TCHREC && TCHREC.claims) || null;
  const TCHFILE = TCHREC ? 'analysis/published-numbers/tch-firmware-reference-' + TCHREC.generated + '.json' : null;
  const DEVNAME = { h10: 'H10', verity: 'Verity', o2: 'O2Ring', forehead: 'Muse' };
  /* The pooled population, as the card must name it: a COUNT and the span of the nights it counted. */
  const tchPop = () => (TCHCLAIMS ? TCHCLAIMS.nightsScored + ' nights, ' + TCHCLAIMS.dateFirst + ' → ' + TCHCLAIMS.dateLast : null);
  const tchSolidPop = () =>
    TCHSOLID && TCHSOLID.population ? TCHSOLID.population.checked + ' of ' + TCHSOLID.population.listed + ' solid nights, ' + TCHSOLID.population.first + ' → ' + TCHSOLID.population.last : null;
  const tchBand = () => (TCHREC ? '±' + TCHREC.band.abs + ' bpm / ' + Math.round(TCHREC.band.rel * 100) + ' %' : null);
  /* TWO AXES, AND THE RECORD STATES ONE OF THEM. `axisCanonical` is the axis the CORNERS ride. The
     reference they are scored against has its own axis, and a record generated before the
     `--reference-axis` flag existed carries no `referenceAxisCanonical`. §∅ — an axis nobody wrote
     down is not the tool's default axis, so this returns null and the clause says so rather than
     printing a value the record never stated. */
  const tchRefAxis = () => (TCHREC && typeof TCHREC.referenceAxisCanonical === 'string' && TCHREC.referenceAxisCanonical ? TCHREC.referenceAxisCanonical : null);
  const tchLegs = () => (TCHREC && TCHREC.referenceAxisLegs && typeof TCHREC.referenceAxisLegs === 'object' ? TCHREC.referenceAxisLegs : null);
  /* BOTH REFERENCE-AXIS LEGS, SIDE BY SIDE, under the owner ruling the producer tool cites by date —
     NO DATE HERE, because a digit inside this composed slice reds the leg in `tests/dex-tests.js` that
     bans a typed pooled figure, and that leg cannot tell a date from a night count. The record stated ONE reference
     axis, so a reader could not see what the other one measured and had no reason to doubt the two
     agree. A record that publishes one leg only says WHICH, by name, rather than leaving the gap
     silent. An older record carries no block at all, and then this clause says nothing — the
     reference-axis sentence above already reports that absence. */
  const tchLegDrift = (leg) => {
    const h = leg && leg.pairedDrift && leg.pairedDrift.corners && leg.pairedDrift.corners.h10;
    return h && Number.isFinite(h.medianAbs) ? h.medianAbs + ' bpm over ' + h.n + ' paired night(s)' : 'no H10 Δσ this leg could compute';
  };
  const tchLegClause = () => {
    const L = tchLegs();
    if (!L) return '';
    const parts = ['device', 'corrected'].filter((k) => L[k]).map((k) => '<b>' + esc(k) + '</b> ' + esc(tchLegDrift(L[k])));
    if (!parts.length) return ' <b>No reference-axis leg is published here:</b> ' + esc(L.absent || 'the record states no reason') + '.';
    return (
      ' <b>Both reference axes, side by side:</b> the H10 median |Δσ| between the host and wall clock axes reads ' +
      parts.join(' and ') +
      '. ' +
      (L.absent ? esc(L.absent) + '.' : 'Neither leg replaces the other, and the pooled figures above are the canonical leg.')
    );
  };
  const TCH_REFUSED = 'reference note REFUSED — the published record did not load, so no pooled figure is shown';
  /* THE CAPTION UNDER EACH HERO, IN PLAIN WORDS. It says what the pooled record found about the hat
     for this device, as numbers a reader can check: the hat's typical value, the measured one, and how
     many nights the hat came close enough. "Measured" for the H10 is a lower bound, because the
     reference is built from the H10's own beats. Every figure comes from the record. */
  function validationLine(k) {
    const ib = TCHAX && TCHAX.inBand && TCHAX.inBand[k];
    const m = TCHMED && TCHMED[k];
    if (!ib || !m || !tchPop()) return TCH_REFUSED;
    const need = TCHREC && TCHREC.band && Number.isFinite(TCHREC.band.passFraction) ? Math.round(TCHREC.band.passFraction * 100) + ' %' : 'the pre-stated share';
    const dir = ib.reads === 'over-reads' ? 'too high' : ib.reads === 'under-reads' ? 'too low' : null;
    return (
      'Over ' +
      tchPop() +
      ': the hat put the ' +
      DEVNAME[k] +
      ' at ' +
      f2(m.classic) +
      ' bpm; measured against the beat reference it is ' +
      f2(m.trueSd) +
      ' bpm' +
      (k === 'h10' ? ' (a lower bound)' : '') +
      (dir ? ', so the hat reads it ' + dir : '') +
      '. The hat came within ' +
      tchBand() +
      ' on ' +
      ib.pass +
      ' of ' +
      ib.of +
      ' nights, and it needs ' +
      need +
      ': ' +
      (ib.status === 'reference-checked' ? 'validated' : 'not validated') +
      ' for the ' +
      DEVNAME[k] +
      '.'
    );
  }
  const tchChecked = (k) => !!(TCHAX && TCHAX.inBand && TCHAX.inBand[k] && TCHAX.inBand[k].status === 'reference-checked');
  /* THE POOLED NOTE UNDER THE HEROES. It names BOTH populations, which is defect 2 of §2: the heroes are
     ONE night and this note is the pooled corpus, and a card that names neither invites the reader to
     read one as the other. The rolling-30 window is deliberately absent — §5.4 keeps the trend on the
     board, never on the card, because a 30-night window moves with every night and reads as news. */
  function renderReferenceNote(nightKey) {
    const host = $('tsValNote');
    if (!host) return;
    if (!TCHALL || !TCHMED || !TCHAX.classic) {
      host.innerHTML = '<b>Checked against a reference: REFUSED.</b> ' + esc(TCH_REFUSED) + '. Nothing was examined here, so this is not a finding about the hat.';
      return;
    }
    const C = TCHAX.classic;
    const dir = (k) => (TCHAX.inBand[k] ? TCHAX.inBand[k].reads + ' the ' + DEVNAME[k] : null);
    /* EVERY interpolated value here comes from the published record, which reaches the page as
       generated, build-time-inlined data. It is data, so it goes through `esc` — the same escaper the
       night list uses — rather than being trusted because a tool wrote it (`tools/xss-sink-gate.mjs`). */
    host.innerHTML =
      '<b>Checked against a reference.</b> Over <b>' +
      esc(tchPop()) +
      '</b>, each device was compared with the beats two independent R-peak detectors agree on (ECGDex and the H10 firmware). ' +
      'The classic hat put <b>' +
      esc(C.pass) +
      ' of ' +
      esc(C.total) +
      '</b> judged optical night-corners inside ' +
      esc(tchBand()) +
      ' of the reference-measured σ, against the pre-stated ' +
      esc(Math.round(TCHREC.band.passFraction * 100)) +
      ' % rule — <b>' +
      esc(TCHALL.status) +
      '</b>. True per-second error: Verity ' +
      esc(f2(TCHMED.verity.trueSd)) +
      ' · O2Ring ' +
      esc(f2(TCHMED.o2.trueSd)) +
      ' bpm, with |bias| ≤ ' +
      esc(f2(TCHCLAIMS.maxAbsBias)) +
      ' bpm on every device. This hat assumes independent errors, but the two optical corners share part of theirs (ρ(V,O) ≈ ' +
      esc(f2(TCHMED.rho ? TCHMED.rho.vo : TCHALL.result.rho.vo)) +
      '), so it <b>' +
      esc([dir('verity'), dir('h10')].filter(Boolean).join(' and ')) +
      '</b>' +
      (tchChecked('o2') ? '; the O2Ring σ̂ is within band on ' + esc(TCHAX.inBand.o2.pass) + ' of ' + esc(TCHAX.inBand.o2.of) + ' nights' : '') +
      '. A correlated-error hat fed the reference ρ did not pass either (' +
      esc(TCHAX.correlated.pass) +
      ' of ' +
      esc(TCHAX.correlated.total) +
      ' in band, ' +
      esc(TCHAX.correlated.refused) +
      ' refused): near ρ ≈ σ<sub>Verity</sub>/σ<sub>O2Ring</sub> the two optical devices cannot be separated from pairwise differences. ' +
      'The solid-night stratum (' +
      esc(tchSolidPop() || 'no stratum in this record') +
      ') reads <b>' +
      esc(TCHSOLID ? TCHSOLID.status : '—') +
      '</b>, and it sits at the pre-stated minimum, so one night either way moves it. ' +
      '<b>Two populations, never mixed:</b> the σ̂ above are ONE night' +
      (nightKey ? ' (' + esc(nightKey) + ')' : '') +
      ', these are the pooled corpus. Source: <code>tools/tch-firmware-reference.mjs</code> · <code>' +
      esc(TCHFILE) +
      '</code> · axis <code>' +
      esc(TCHREC.axisCanonical) +
      '</code> · reference axis ' +
      (tchRefAxis()
        ? '<code>' + esc(tchRefAxis()) + '</code>'
        : '<b>not recorded</b> — this record does not state which timebase the reference itself rode, so whether the comparison is same-axis is unknown') +
      '.' +
      tchLegClause();
  }
  /* THE HERO SHOWS A MEASUREMENT WHEN THE NIGHT HAS ONE. With the H10's `_RR.txt` the worker measures
     each corner against this night's beat reference, and that σ is the headline; the hat's σ̂ stays
     beside it. Without the file the hero is the hat's σ̂, and says so. */
  const refOf = (real) => (real && real.reference && real.reference.ok ? real.reference : null);
  /* THE ROW LEADS WITH THE MEASURED σ WHEN THE REFERENCE MEASURED EVERY CORNER THE GATES LEFT. A corner a
     gate nulled carries its reason, so it does not send the other corners back to the hat's estimate. The
     cards above decide per corner, and the row then prints the same numbers. LOCAL and pure. */
  function rowIsMeasured(R, keys) {
    if (!R || !R.sigma) return false;
    const has = (k) => Number.isFinite(R.sigma[k]);
    return keys.some(has) && keys.every((k) => has(k) || !!(R.cornerReason && R.cornerReason[k]));
  }
  /* ∅ THE DERIVED FIGURES FOLLOW THE POINT ESTIMATE. A corner with no σ̂ carries no interval. A corner the
     lead gate nulled carries no running σ̂ either: the job reads the raw series and does not know the gate.
     A negative-variance corner KEEPS its running prefixes, because a shorter prefix can solve. */
  function gateDerive(real, derive, corners) {
    if (derive.ci) for (const k of corners) if (real.sigma[k] == null) derive.ci[k] = null;
    if (real.h10Unreliable && derive.running) derive.running = derive.running.map((r) => ({ ...r, h10: null }));
    return derive;
  }
  /* ── THE HAT OVER THE REFERENCE'S OWN SECONDS (row `2026-11-26-four-corner-hat-still-over-reads-the-chest`)
     The measured σ beside it covers the reference's key set, and the headline σ̂ covers the three-way
     per-second intersection. Printing both figures without their sets is what let a ratio of two
     sigmas read as the hat's bias. This clause states the set, so the two numbers compare.
     ∅ A corner the hat refused reads `refused`, never a number: the worker nulls a negative variance,
     and a formatted null would publish an absence as a figure. LOCAL and pure — `tests/dex-tests.js`
     slices it out of this source and runs it. */
  function refHatText(R, keys, fmt) {
    if (!R || !R.hat) return '';
    const ks = Array.isArray(keys) ? keys : [keys];
    if (!ks.length) return '';
    const vals = ks.map((k) => (Number.isFinite(R.hat[k]) ? fmt(R.hat[k]) : 'refused'));
    const span = Number.isFinite(R.n) ? R.n + ' s' : 'seconds';
    return 'over the reference’s own ' + span + ' the hat reads ' + vals.join(' / ');
  }
  /* §∅ · THE WORDS FOR A CORNER WITH NO σ̂. The worker names the reason beside each null corner, and the
     page prints that reason. It never guesses one: "negative variance" stood here for each null corner,
     also for a corner whose variance nobody measured. PURE, so the suite runs it.
     A PAIR variance below 0 gets no literature note: `neg` stays null there. The note is about a corner that
     solves negative from good pairs, and a pair below 0 is a fault of the input. */
  function whyNoSigma(o, k) {
    const r = o && o.cornerReason ? o.cornerReason[k] : null;
    if (!r) return 'no σ̂, and no reason recorded';
    const words = {
      'negative-variance': 'negative variance',
      'zero-variance': 'variance of zero',
      'no-variance': 'no variance measured',
      'no-shared-seconds': 'fewer than two shared seconds',
      'no-weighted-pairs': 'no second with a weight',
      'fewer-than-12-windows': 'fewer than 12 shared seconds',
      'pair-variance-absent': 'a pair of corners has no variance',
      'pair-variance-negative': 'a pair of corners has a variance below zero, so the solver refused',
      'singular-design': 'the pairs of corners do not fix one answer',
      'duplicate-corner-name': 'two corners have the same name',
      'fewer-than-three-corners': 'fewer than three corners'
    };
    return Object.prototype.hasOwnProperty.call(words, r) ? words[r] : String(r);
  }
  function hero(k, real, derive) {
    const v = $('hero-' + k + '-val'),
      u = $('hero-' + k + '-unit'),
      kind = $('hero-' + k + '-kind');
    if (!v) return;
    const note = v.parentElement.querySelector('.ts-valid');
    /* ∅ A CORNER THE NIGHT DID NOT CARRY, OR THAT A GATE REMOVED, READS ITS REASON IN WORDS (owner ruling
       2026-11-29: every corner is an ordinary corner, so every hero says what happened to its own). */
    if (real && cornersOf(real).indexOf(k) < 0) {
      const why = (real.dropped && real.dropped[k]) || (real.absent && real.absent[k]) || 'not in this night’s solve';
      v.textContent = '—';
      v.style.color = MUT;
      if (kind) kind.textContent = 'σ̂';
      if (u) u.textContent = (real.dropped && real.dropped[k] ? 'dropped — ' : 'absent — ') + (why === 'no-muse-file' ? 'no Muse …_RAW.txt on this night' : why);
      if (note) note.textContent = '';
      return;
    }
    const NM = real ? cornersOf(real) : DKEYS;
    const R = refOf(real);
    const meas = R && R.sigma && DKEYS.indexOf(k) >= 0 ? R.sigma[k] : null;
    const hat = real ? real.sigma[k] : null;
    const useMeas = Number.isFinite(meas);
    const s = useMeas ? meas : hat;
    v.textContent = f2(s);
    v.style.color = s == null ? (real ? FLAG : MUT) : DEV[k].col;
    if (kind) kind.textContent = useMeas ? 'σ' : 'σ̂';
    const ci = derive && derive.ci && derive.ci[k];
    if (u) {
      const txt = useMeas
        ? 'bpm · measured on this night against the beat reference' + (k === 'h10' ? ', a lower bound' : '') + ' · the hat over the ' + NM.length + '-way overlap said ' + f2(hat)
        : s == null
          ? real
            ? whyNoSigma(real, k) + ' — not a number'
            : 'bpm'
          : 'bpm · the ' + NM.length + '-corner hat’s estimate' + (ci ? ' · 95 % CI ' + f2(ci.lo) + ' – ' + f2(ci.hi) : ' · CI unavailable' + deriveTail(derive));
      const rh = useMeas ? refHatText(R, k, f2) : '';
      u.innerHTML = (real && s != null ? evb(useMeas ? 'refNight' : 'hat') + ' ' : '') + esc(txt) + (rh ? ' · ' + evb('hatRef') + ' ' + esc(rh) : '');
    }
    if (note) {
      /* The pooled record scores the classic triple only, so the forehead's line says that instead of
         reading as a record that failed to load. */
      if (DKEYS.indexOf(k) < 0) {
        note.textContent = real ? 'The pooled beat-reference record scores the H10, Verity and O2Ring only, so no pooled check exists for this corner.' : '';
        note.classList.toggle('ts-unval', !!real);
      } else {
        const why = real && !useMeas && real.reference && real.reference.reason ? 'No beat reference on this night (' + real.reference.reason + '). ' : '';
        note.textContent = why + validationLine(k);
        note.classList.toggle('ts-unval', !useMeas && !tchChecked(k));
      }
    }
  }
  function renderSkip(nt, real) {
    for (const k of CORNERS) hero(k, null, null);
    renderIndependence(null);
    $('heroNight').textContent = nt.key;
    renderReferenceNote(nt.key);
    kpi('kOverlap', '—', 'no overlap of three or more corners solved', 'bad');
    kpi('kMethod', 'not solved', real.reason || 'no result', 'bad');
    const vFail = real.failure && real.failure !== 'clock-step' ? real.failure : null;
    kpi('kGate', vFail ? 'Verity: ' + vFail : '—', vFail ? 'the Verity gate skipped the night' : '', vFail ? 'warn' : '');
    clockCard(real);
    gateEvidence(real);
    kpi('kSource', '—', polarityText(real.polarity));
    kpi('kSum', '—', '');
    kpi('kR', '—', '');
    for (const id of CARDS) setEmpty(id, 'This night could not be solved — ' + (real.reason || 'no result'), true);
    renderFourCorner(null);
    badgeAll(null);
  }
  /* ── INDEPENDENCE SENSITIVITY — what THIS night can and cannot say about correlated errors ────────
     The owner's question is "how much of the σ decomposition survives correlated-error assumptions".
     🔴 THE DIRECT ANSWER IS NOT THIS ROW. It is the pooled note above, and that note is COMPOSED FROM
     THE PUBLISHED RECORD (`codegen/generated/tch-reference-record.js`), so no count or σ is repeated here: measured against
     a two-detector consensus over the recorded population, the classic hat misses the pre-stated band
     fraction, under-reads the Verity and over-reads the H10, because the optical errors correlate. This row
     answers the adjacent, per-night question — how fast this night's decomposition would move if the
     errors were correlated, and how precisely ρ would have to be known for that to be pinned down.
     Both are stated, in that order, so the new row cannot be read as the answer to the question.

     WHAT IT DELIBERATELY DOES NOT DO:
     · It never prints "independent ✓". A negative variance — the standard "your independence assumption
       is broken" tell — requires ρ > σ₀_A/σ₀_B (derived and measured, PR #1824), so with near-equal error
       floors a real ρ of 0.3–0.5 produces NO negative at any N: every corner comes back positive, the
       trio looks clean, and the assumption is silently violated. A positive solve is not evidence of
       uncorrelated errors, and no amount of data makes it one. #3123 is that law in the wild — its pooled
       optical ρ sat BELOW the σ_V/σ_O onset, which is exactly why nothing went negative. (Deliberately
       no digits: that run's ρ is not this record's, and the figure a reader needs is the one the note
       renders from the record.)
     · It states no BAND around ρ_crit, because there is none to state. KNIFE-EDGE §2 asked for a margin
       and the measurement refused it: σ's sensitivity to ρ rises smoothly to the boundary with no regime
       change (dσ per 0.01 of ρ: −0.030 at distance 0.200, −0.183 at 0.010, −0.324 at 0.002). Where the
       regimes do not separate, publish the sensitivity, not a threshold.
     · It does not substitute the pooled ρ for this night's. This night's error correlation is NOT
       computable here — the ECGDex × firmware-RR reference lives in `tools/tch-firmware-reference.mjs`,
       not in the worker — so that slot REFUSES with the reason (CLAUDE.md §∅), never 0. Assuming ρ = 0 is
       precisely the assumption under test, so defaulting it would answer the question with itself.
       Residue `2026-09-26-tch-hat-misattributes-shared-optical-error` is where that moves into the
       worker; when it does, the measured ρ may be DISPLAYED here for identifiability and must NEVER be
       fed into the solve (KNIFE-EDGE §5, leave-one-out only). */
  /* The pooled optical ρ — read from the record, external to this night, and `null` when no record
     loaded rather than a remembered constant. The value moved when the population grew, which is the
     whole reason no pooled figure may be typed into this file (no digits here, by design). */
  const RHO_REF = TCHMED && TCHMED.rho && Number.isFinite(TCHMED.rho.vo) ? TCHMED.rho.vo : TCHALL && TCHALL.result && TCHALL.result.rho ? TCHALL.result.rho.vo : null;
  function renderIndependence(real) {
    const host = $('tsIndep');
    if (!host) return;
    const S = window.AnalysisStats;
    const pv = real && real.pairVars;
    const f2 = (x) => (Number.isFinite(x) ? x.toFixed(2) : '—');
    const f3 = (x) => (Number.isFinite(x) ? x.toFixed(3) : '—');
    if (!S || typeof S.tchRhoCrit !== 'function') {
      host.innerHTML =
        '<b>Independence sensitivity: NOT COMPUTED.</b> The shared statistics kernel (<code>AnalysisStats.tchRhoCrit</code>) did not load, so nothing was examined — this is not a finding about the night. ' +
        evb('rhoCrit');
      return;
    }
    const NMi = cornersOf(real);
    if (real && NMi.join(',') !== DKEYS.join(',')) {
      /* ρ_crit is the closed form of the THREE-corner hat (`tchRhoCrit(vHV, vHO, vVO)`), so a night that
         solved another corner set refuses it by name rather than reading as a night with no variances. */
      host.textContent =
        'Independence sensitivity: REFUSED. The collapse-point closed form is defined on the H10 · Verity · O2Ring triple, and this night solved ' +
        NMi.map((k) => DEVNAME[k]).join(' · ') +
        '. No value is shown in its place.';
      host.insertAdjacentHTML('beforeend', ' ' + evb('rhoCrit'));
      return;
    }
    if (!pv || !Number.isFinite(pv.hv) || !Number.isFinite(pv.ho) || !Number.isFinite(pv.vo)) {
      host.innerHTML =
        '<b>Independence sensitivity: REFUSED.</b> This night carries no pairwise difference variances, so the collapse point cannot be located. No value is shown in their place. ' + evb('rhoCrit');
      return;
    }
    /* Corner mapping is load-bearing: the worker solves `threeCorneredHat(vHV, vHO, vVO)` with A = H10,
       B = Verity, C = O2Ring, so ab = H10·Verity, ac = H10·O2Ring, bc = Verity·O2Ring. The operating
       point is ρ = 0 on every pair because that IS the hat's assumption — ρ_crit is then "how much
       shared error this night's variances would tolerate before a corner collapses to zero". */
    const PAIR = { ab: 'H10 · Verity', ac: 'H10 · O2Ring', bc: 'Verity · O2Ring' };
    const r = S.tchRhoCrit(pv.hv, pv.ho, pv.vo, { ab: 0, ac: 0, bc: 0 });
    const parts = [];
    for (const k of ['ab', 'ac', 'bc']) {
      const d = r && r.pairs && r.pairs[k];
      if (!d) {
        parts.push(PAIR[k] + ' — no collapse in range');
        continue;
      }
      const up = d.up ? 'ρ ≥ ' + f2(d.up.at) : null;
      const dn = d.down ? 'ρ ≤ ' + f2(d.down.at) : null;
      parts.push(PAIR[k] + ' — ' + [up, dn].filter(Boolean).join(' or '));
    }
    const n = r && r.nearest;
    const sens = n && Number.isFinite(n.sigmaPerRho) ? f3(Math.abs(n.sigmaPerRho)) + ' bpm per 0.01 of ρ' : 'not computable';
    const need = n && Number.isFinite(n.rhoFor0p1) ? '± ' + f3(n.rhoFor0p1) : 'not computable';
    host.innerHTML =
      '<b>Independence sensitivity — this night.</b> The hat above assumes the three corners\u2019 errors are uncorrelated. ' +
      'A corner of THIS night\u2019s solve reaches zero at: ' +
      parts.join(' · ') +
      '. ' +
      evb('rhoCrit') +
      (n ? ' Nearest is <b>' + PAIR[n.pair] + '</b>, ' + f2(n.margin) + ' of correlation away; there the σ̂ moves <b>' + sens + '</b>. ' + evb('rhoSens') : '') +
      (n ? ' To pin that corner\u2019s σ̂ to ±0.1 bpm, ρ would have to be known to <b>' + need + '</b> — a requirement, not a measurement. ' + evb('rhoNeed') : '') +
      (refOf(real) && refOf(real).rho && Number.isFinite(refOf(real).rho.vo)
        ? ' <b>This night\u2019s own ρ, measured against the beat reference:</b> Verity–O2Ring ' +
          esc(f2(refOf(real).rho.vo)) +
          ' · H10–Verity ' +
          esc(f2(refOf(real).rho.hv)) +
          ' · H10–O2Ring ' +
          esc(f2(refOf(real).rho.ho)) +
          '. ' +
          evb('refNight') +
          ' '
        : ' <b>This night\u2019s own ρ: REFUSED</b> — ' +
          esc((real && real.reference && real.reference.reason) || 'no beat reference was built for this night') +
          ', so it is not substituted with 0; assuming independence is the assumption under test. ') +
      (Number.isFinite(RHO_REF) ? 'Pooled, external, NOT this night: ρ ≈ ' + f2(RHO_REF) + ' optical over ' + tchPop() + '. ' : 'Pooled, external ρ: REFUSED — the published record did not load. ') +
      evb('rhoRef') +
      ' <b>No "independent ✓" is shown here, and none is available:</b> a negative variance needs ρ > σ₀_A/σ₀_B, so a positive solve is not evidence of uncorrelated errors at any n. ' +
      'No band around the collapse point is given either — sensitivity rises smoothly to it, with no regime to threshold on.';
  }
  /* THE OVERLAP IS A SELECTION, SO SAY HOW MUCH OF EACH STREAM IT KEPT. The hat runs on the seconds
     all three corners share. `coverage` is each corner's own seconds, so n ÷ coverage is the share of
     that stream the σ̂ describes. §∅: a payload without `coverage` (an older worker) says so. */
  function coverageText(real) {
    const c = real && real.coverage;
    if (!c) return "each corner's own coverage was not reported";
    const pct = (k) => (c[k] > 0 ? Math.round((100 * real.n) / c[k]) + ' %' : '—');
    return (
      'share of each stream: ' +
      cornersOf(real)
        .map((k) => DEVNAME[k] + ' ' + pct(k))
        .join(' · ')
    );
  }
  /* ══ THE FOUR-CORNER PANEL (owner ask #8914) ══════════════════════════════════════════════════
     The section is BUILT HERE rather than in the page shell, because the shell is a build output and
     an author PR carries none (CLAUDE.md §5). It is created once, keyed by id, and refilled on every
     solve — so a second night never stacks a second copy.

     IT ALWAYS RENDERS, and that is deliberate. A panel that simply vanished would be
     indistinguishable from a panel that vanished because the solver FAILED, which is the §∅ shape
     this repo forbids. A refusal prints the solver's own reason. */
  /* ── THE PANEL'S ONE HTML SINK ───────────────────────────────────────────────────────────────
     `verify:xss-sink` reads every new `innerHTML` line, and this panel writes markup on two paths:
     the refusal paragraph and the solved tables. Both go through this one helper, so the gate has a
     single line to judge and the ALLOW entry that carries the reason names one sink rather than a
     shape that any later line in this file would inherit. What the panel interpolates is a number
     through `cell()` or `toFixed`, a corner label from this file's own `DEV` table, a refusal name
     through `esc(String(...))`, or `evb()` output, which is `MetricRegistry.badge()` markup over a
     static EV key. No file name and no parsed cell reaches it. */
  function setFourHTML(el, parts) {
    el.innerHTML = parts.join('');
  }
  function renderFourCorner(real) {
    const anchor = $('tsIndep');
    if (!anchor) return;
    /* THE PANEL GOES DIRECTLY AFTER THE ANCHOR, INSIDE THE MAIN COLUMN (owner, 2026-11-29: "i dont see
       any 4rth corner surfaced or visualized"). `#tsIndep` has no `.card` ancestor in the shell, so the
       old fallback (the nearest card, else the anchor parent) resolved to `<main class="main-content">`
       and put the panel AFTER it: a third child of the `.app-shell` grid (260 px sidebar + main), which
       wraps into the 260 px sidebar column below the whole page, with a copy of main's class. The page
       solved four corners and drew them where nobody looks. */
    let host = $('tsFour');
    if (!host) {
      host = document.createElement('section');
      host.id = 'tsFour';
      host.className = 'chart-card';
      host.style.margin = '0 0 var(--sp-3,12px)';
      anchor.insertAdjacentElement('afterend', host);
    }
    /* THE MATRIX PANEL READS `real.nhat`: the solver's full result over the SAME corners and the SAME
       seconds as the heroes (owner ruling 2026-11-29 — one hat over every corner the night carried,
       superseding board #8984 decision 1, which kept a separate three-way headline grid). */
    const F = real && real.nhat;
    const FK = F && Array.isArray(F.names) && F.names.length ? F.names : cornersOf(real);
    const nm = (k) => DEV[k].name;
    const cell = (x, d) => (Number.isFinite(x) ? x.toFixed(d == null ? 2 : d) : '—');
    const H = ['<h3>' + FK.length + ' corners — the matrix behind the hat ' + evb('four') + '</h3>'];
    if (!F || !F.ok) {
      const why = (F && F.reason) || (real ? 'the worker sent no matrix for this night' : 'no night solved');
      const words = whyNoSigma({ cornerReason: { all: why } }, 'all');
      H.push(
        '<p><b>The solver returned no matrix:</b> <code>' +
          esc(String(why)) +
          '</code>' +
          (words === String(why) ? '' : ' — ' + esc(words)) +
          '.' +
          (F && Number.isFinite(F.seconds) ? ' Shared overlap ' + F.seconds + ' s.' : '') +
          ' ∅ The refusal is the result — no number is drawn from an input this page could not measure.</p>'
      );
      setFourHTML(host, H);
      return;
    }
    H.push(
      '<p>Solved on the <b>' +
        F.seconds +
        ' s</b> all ' +
        FK.length +
        ' corners share' +
        (Number.isFinite(F.spanMin) ? ' (' + F.spanMin + ' min span)' : '') +
        ', the SAME seconds as the hero cards above. ' +
        (FK.length * (FK.length - 1)) / 2 +
        ' pairwise variances over ' +
        FK.length +
        ' unknowns' +
        (FK.length > 3 ? ', by least squares.' : ', solved exactly: the classic three-cornered hat.') +
        '</p>'
    );
    // ── each corner's recovered σ̂, with its own named refusal ────────────────────────────────
    /* THE FOUR CORNERS ARE DRAWN, NOT ONLY TABULATED (owner, 2026-11-29: "Introduce 4th corner ... make
       it chart and graph rich"). `FusedNightUI.nCornerPanel` draws this result shape the same way on all
       three fused pages: σ̂ per corner, the pairwise variance heatmap, each corner across the sub-hats and
       the signed residual. The tables stay below as the numbers behind the charts, folded. */
    H.push('<div id="tsFourCharts"></div>');
    H.push('<details class="fn-numbers"><summary>The numbers behind the charts</summary>');
    H.push('<table class="tbl"><thead><tr><th>corner</th><th>σ̂ (bpm)</th><th>σ̂² (bpm²)</th><th>note</th></tr></thead><tbody>');
    for (const k of FK) {
      const sg = F.sigma ? F.sigma[k] : null,
        vr = F.variance ? F.variance[k] : null;
      H.push(
        '<tr><td>' +
          esc(nm(k)) +
          ' <span class="mut">' +
          esc(DEV[k].kind) +
          '</span></td><td style="color:' +
          DEV[k].col +
          '">' +
          cell(sg) +
          '</td><td>' +
          cell(vr) +
          '</td><td>' +
          (sg == null ? esc(whyNoSigma(F, k)) : '') +
          '</td></tr>'
      );
    }
    H.push('</tbody></table>');
    /* A NEGATIVE CORNER KEEPS ITS SOLVED VARIANCE and reads σ̂ null with the words of `negative-variance` beside it,
       which is the treatment the three-corner path already gives. Least squares can push a corner
       negative that an exact triple kept positive, and the reverse — which is why the sub-hats below
       are worth drawing rather than summarising. */
    // ── the 4×4 pairwise matrix: the hat's own input, nothing derived ─────────────────────────
    H.push('<h4>Pairwise variance of the per-second HR difference ' + evb('fourPair') + '</h4>');
    H.push('<table class="tbl"><thead><tr><th></th>');
    for (const k of FK) H.push('<th>' + esc(nm(k)) + '</th>');
    H.push('</tr></thead><tbody>');
    for (const a of FK) {
      H.push('<tr><th>' + esc(nm(a)) + '</th>');
      for (const b of FK) {
        if (a === b) {
          H.push('<td class="mut">σ̂² ' + cell(F.variance ? F.variance[a] : null) + '</td>');
          continue;
        }
        const v = F.pair ? (F.pair[a + '|' + b] != null ? F.pair[a + '|' + b] : F.pair[b + '|' + a]) : null;
        /* ∅ A pair the night could not measure is LEFT OUT of the solve and reads an em dash with its
           own word here — never a zero, which is a legal variance and would read as two devices that
           agreed perfectly. */
        H.push('<td>' + (v == null ? '<span class="mut">absent</span>' : cell(v)) + '</td>');
      }
      H.push('</tr>');
    }
    H.push('</tbody></table>');
    // ── the three-corner sub-hats: the coupling, drawn rather than described ─────────────────
    H.push('<h4>The three-corner sub-hats ' + evb('fourSub') + '</h4>');
    H.push(
      '<p>With N corners each corner sits in (N−1)(N−2)/2 of the triples. The hat is linear in the pairwise variances, so one corner’s σ̂ moves when ANOTHER corner’s stream changes (memory <code>tch-corners-are-coupled</code>: σ_H10 moved 0.20 bpm on one night with <code>ecgdex-dsp.js</code> byte-identical). The spread down each column below IS that coupling, on one night.</p>'
    );
    const subs = Array.isArray(F.subHats) ? F.subHats : [];
    /* The solver gives a sub-hat no reason, only its variances. A variance below zero is the reason then. */
    const subWhy = (sh, k) => {
      const given = sh.cornerReason && sh.cornerReason[k];
      if (!given && !(sh.variance && sh.variance[k] < 0)) return 'not solved';
      return whyNoSigma({ cornerReason: { [k]: given || 'negative-variance' } }, k);
    };
    if (!subs.length) H.push('<p class="mut">The solver returned no sub-hats for this night.</p>');
    else {
      H.push('<table class="tbl"><thead><tr><th>triple</th>');
      for (const k of FK) H.push('<th>' + esc(nm(k)) + '</th>');
      H.push('</tr></thead><tbody>');
      for (const sh of subs) {
        const names = sh && sh.names ? sh.names : [];
        H.push('<tr><td>' + names.map((k) => esc(DEV[k] ? nm(k) : k)).join(' · ') + '</td>');
        for (const k of FK) {
          const inIt = names.indexOf(k) >= 0;
          const sg = inIt && sh.sigma ? sh.sigma[k] : null;
          H.push('<td>' + (!inIt ? '<span class="mut">·</span>' : sg == null ? esc(subWhy(sh, k)) : cell(sg)) + '</td>');
        }
        H.push('</tr>');
      }
      H.push('</tbody></table>');
    }
    // ── the residual: the ONLY reading that says whether the night fits the model ─────────────
    H.push('</details>');
    const R = F.residual;
    H.push('<h4>Fit residual ' + evb('fourResid') + '</h4>');
    if (!R || !Number.isFinite(R.rms) || (FK.length === 3 && !(R.df > 0)))
      H.push('<p class="mut">∅ No residual — three corners give three equations for three unknowns, so the fit is exact and was never tested. A fourth corner makes it testable.</p>');
    else {
      let worst = null;
      if (R.perPair)
        for (const k of Object.keys(R.perPair)) {
          const e = Math.abs(R.perPair[k]);
          if (worst == null || e > worst.e) worst = { k: k, e: e };
        }
      // at four corners the two pairs that share no corner carry the same residual, so the worst is a tie
      const tied = worst
        ? Object.keys(R.perPair).filter(function (k) {
            return Math.abs(Math.abs(R.perPair[k]) - worst.e) <= 1e-6 * Math.max(1e-9, worst.e);
          })
        : [];
      H.push(
        '<p>rms <b>' +
          cell(R.rms) +
          ' ' +
          esc(String(R.unit || 'bpm^2')) +
          '</b> over ' +
          (Number.isFinite(R.df) ? R.df : '—') +
          ' degree' +
          (R.df === 1 ? '' : 's') +
          ' of freedom' +
          (worst
            ? (tied.length > 1 ? ' · the pairs that disagree most are ' : ' · the pair that disagrees most is ') +
              tied
                .map(function (k) {
                  return '<code>' + esc(k) + '</code>';
                })
                .join(' and ') +
              ' at ' +
              cell(worst.e)
            : '') +
          '. A residual near zero says the measured variances are CONSISTENT with independent corner errors. It does not say they ARE independent.</p>'
      );
    }
    /* ══ THE CAVEAT THAT HAS TO BE HERE, NOT IN A FOOTNOTE ══════════════════════════════════════
       The fourth corner is a THIRD OPTICAL corner. Memory `tch-negative-variance-onset-law` derives
       the negative-variance tell as ρ > σ₀_A/σ₀_B over the two paired corners' FLOOR σ, which does
       not depend on N. So with near-equal floors a real ρ of 0.3 or 0.5 produces no negative at any
       number of corners: every variance comes back positive and the assumption is silently violated.
       Three PPG sites share perfusion and motion error, so the risk GREW with this corner while the
       only tell for it stayed exactly as weak. Saying that here is the honest version of the ask. */
    H.push(
      '<p class="warn-note">⚠ <b>More corners do not make the independence assumption safer — optical corners make it harder.</b> The Verity, O2Ring and Muse are optical sites, and optical sites share perfusion and motion error. The standard tell for correlated error is a negative recovered variance, and that tell needs ρ &gt; σ₀<sub>A</sub>/σ₀<sub>B</sub> for the paired corners’ floor σ. It does not depend on the number of corners, so near-equal floors hide a real ρ of 0.3–0.5 at any N: every σ̂ above can come back positive with the assumption broken. The residual tests the FIT, not the independence. Every number in this panel is ' +
        evb('four') +
        '.</p>'
    );
    const fs = real.nhat ? real.nhat.foreheadSource : null;
    /* ── THE FOREHEAD AXIS STATUS, SAID OUT LOUD (row
       2026-11-26-the-forehead-corner-publishes-no-axis-status) ────────────────────────────────────
       The corner's per-second grid rides `relSec`, which takes the host-axis correction, and no
       surface stated whether that correction ran. So a reader could not tell a corrected forehead
       map from a drawn one. Osprey measured the correction running on all 4 Muse segments (board
       #9315), which makes this a REPORTING repair.
       THREE RULES THIS TEXT KEEPS, each one a way the line could lie:
         · `null` is "nobody measured", and it prints as "not read" — never as a no and never as a 0.
         · a DRAWN device column publishes `ppm` as null BY DESIGN (`clock.js` nulls it and names the
           reason), so the drawn figure prints under its own words — a number to report, never a rate
           to spend.
         · the applied state is the spine's own verdict, forwarded, so this line cannot outlive a
           change in `ppgdex-dsp.js`. */
    const axisText = (ax) => {
      if (!ax) return 'Forehead clock axis: not read — this corner published no axis object.';
      const yn = (v) => (v === true ? 'yes' : v === false ? 'no' : 'not read');
      const num = (v, u, d) => (Number.isFinite(v) ? v.toFixed(d) + u : 'not read');
      const parts = [
        'axis resolved: ' + yn(ax.ok),
        'correction applied to the per-second grid: ' + yn(ax.applied),
        'the host column is a second clock: ' + yn(ax.independent),
        'anchors: ' + (Number.isFinite(ax.anchors) ? String(ax.anchors) : 'not read')
      ];
      if (ax.timingSource) parts.push('timing source: <code>' + esc(ax.timingSource) + '</code>');
      /* `deviceDrawn` is the provenance key, and `ppgdex-dsp.js` omits it on a measured column, so an
         absent flag beside `drawn: false` is the measured answer and not an unknown one. */
      const drawnFlag = ax.deviceDrawn != null ? ax.deviceDrawn : ax.drawn;
      let drawnPart;
      if (drawnFlag === true) {
        drawnPart =
          'The device column reads <b>DRAWN</b>, so the spine publishes no rate for it' +
          (ax.ppmReason ? ' (' + esc(ax.ppmReason) + ')' : '') +
          '. The figure it measured over that column is ' +
          num(ax.drawnPpm, ' ppm', 2) +
          ', which this page reports and no consumer may spend as a rate.';
      } else if (drawnFlag === false) {
        drawnPart = 'The device column reads measured, not drawn, and the rate over it is ' + num(ax.ppm, ' ppm', 2) + '.';
      } else {
        drawnPart = 'Whether the device column is drawn: not read, so neither rate beside it is readable.';
      }
      const startPart = Number.isFinite(ax.startCorrectionMs)
        ? ' The series sits at the recording start, and the constant the node took off there is ' + num(ax.startCorrectionMs, ' ms', 1) + '.'
        : ax.startCorrectionReason
          ? ' The node could take no start baseline: ' + esc(ax.startCorrectionReason) + '.'
          : '';
      return 'Forehead clock axis — ' + parts.join(' · ') + '. ' + drawnPart + startPart;
    };
    if (fs) H.push('<p class="mut">' + evb('axis') + ' ' + axisText(fs.axis) + '</p>');
    if (fs)
      H.push(
        '<p class="mut">Forehead corner read through the same HR path as the other optical corners (3-LED consensus → PPI → Malik correction), with two STATED constants: polarity ' +
          (fs.signStated === -1 ? '−1' : esc(String(fs.signStated))) +
          ' (the headband reports received light, which falls at systole) and the foot re-timed at ' +
          (Number.isFinite(fs.footHiHz) ? fs.footHiHz + ' Hz' : '—') +
          '. A stated sign is not a vote, so no channel-consensus stamp is claimed for it.</p>'
      );
    setFourHTML(host, H);
    const fc = $('tsFourCharts');
    if (fc && window.FusedNightUI) {
      const BADGE = { sigma: 'four', pair: 'fourPair', sub: 'fourSub', resid: 'fourResid' };
      window.FusedNightUI.nCornerPanel(fc, Object.assign({}, F, { names: FK }), {
        unit: 'bpm',
        badge: (h, kind) => h.insertAdjacentHTML('beforeend', evb(BADGE[kind]))
      });
    }
  }
  function renderAll(nt, real, derive) {
    $('heroNight').textContent = nt.key;
    renderReferenceNote(nt.key);
    const NM = cornersOf(real);
    for (const k of CORNERS) hero(k, real, derive);
    renderIndependence(real);
    renderFourCorner(real);
    kpi('kOverlap', hmOf(real.n), real.n + ' s on the aligned 1 Hz grid · ' + coverageText(real), 'good');
    /* D7 option A (owner's pick 2026-10-12): the worker's point is the UNWEIGHTED hat (tchSigmas), and so
       is every CI replicate and running prefix (DEEP-AUDIT-VI F16: the CI's estimator follows the point's),
       so the label names the estimator that actually produced the numbers. The retired fused-weight hat
       rides along as `real.fusedDiag` and is shown as a DIAGNOSTIC in the sub-line — same three corners,
       weighted by DSP confidence × consensus trust, never the published σ. `estimator` is the worker's own
       machine field, read here rather than assumed, so the label cannot outlive a re-point. */
    const fd = real.fusedDiag;
    const nulls = NM.filter((k) => real.sigma[k] == null);
    const fdTxt = fd
      ? DKEYS.map((k) => DEV[k].name.split(' ')[0] + ' ' + (fd[k] == null ? whyNoSigma(fd, k) : f2(fd[k]))).join(' · ')
      : 'no fused diagnostic — it runs on the H10/Verity/O2Ring triple';
    kpi(
      'kMethod',
      nulls.length ? 'a corner has no σ̂' : real.estimator === 'classic' ? 'unweighted hat' : real.estimator === 'n-corner' ? NM.length + '-corner hat' : String(real.estimator),
      (nulls.length
        ? nulls.map((k) => SHORT[k] + ': ' + whyNoSigma(real, k)).join(' · ') + (real.neg ? ' — see the literature note' : '')
        : 'equal-weight σ̂ over ' + NM.length + ' corners: ' + NM.map((k) => SHORT[k]).join(' · ')) +
        ' · retired fused diagnostic: ' +
        fdTxt,
      nulls.length ? 'warn' : 'good'
    );
    /* A GATE THAT DID NOT RUN IS NOT A PASS. `gates` says which corner gates ran on this corner set; a
       dropped corner names the gate that removed it. */
    const G = real.gates || { verity: true, h10: true };
    const gTxt = [G.verity ? 'Verity harmonic gate ran' : 'Verity gate not run (no Verity corner)', G.h10 ? 'H10 lead gate ran' : 'H10 lead gate not run (it needs the H10/Verity/O2Ring triple)'].join(
      ' · '
    );
    const dropped = real.dropped && Object.keys(real.dropped).length ? Object.keys(real.dropped) : [];
    kpi(
      'kGate',
      real.h10Unreliable ? 'H10 nulled' : dropped.length ? dropped.map((k) => SHORT[k]).join(', ') + ' dropped' : G.verity && G.h10 ? 'both gates ok' : 'gates partly run',
      (real.h10Unreliable ? real.h10Fault + ' · ' : '') + (dropped.length ? dropped.map((k) => real.dropped[k]).join(' · ') + ' · ' : '') + gTxt,
      real.h10Unreliable ? 'bad' : dropped.length || !(G.verity && G.h10) ? 'warn' : 'good'
    );
    gateEvidence(real);
    clockCard(real);
    // every corner's source, because a σ̂ is only comparable across nights that read the same inputs
    const short = (x) =>
      x
        ? String(x)
            .replace(/^ring·/, '')
            .replace(/·.*$/, '')
        : '—';
    kpi(
      'kSource',
      NM.map((k) => (k === 'h10' ? short(real.h10Source) : k === 'verity' ? short(real.source) : k === 'o2' ? short(real.o2Source) : 'Muse')).join(' · '),
      NM.map((k) => SHORT[k] + ' ' + ((k === 'h10' ? real.h10Source : k === 'verity' ? real.source : k === 'o2' ? real.o2Source : 'forehead PPG') || '—')).join(' · ') +
        (NM.indexOf('verity') >= 0 ? veritySourceNote(real) + ' · ' + polarityText(real.polarity) : ''),
      ''
    );
    const o2k = {
      'ring·156-markers': ['finger pleth · 156 beat markers', "the ring firmware's own per-beat markers in its raw pleth → PPI → per-second HR"],
      ring·PPGDSP: ['finger pleth · PPGDSP feet', 'pulse feet detected in the raw pleth by PPGDSP → PPI → per-second HR']
    }[real.o2Source] || ['finger pulse · 1 Hz native', 'direct pulse reading (OxyDex registry `meanHr`)'];
    DEV.o2.kind = o2k[0];
    EV.hrO2 = ['measured', o2k[1]];
    let ss = 0,
      solved = 0;
    for (const k of NM)
      if (real.sigma[k] != null) {
        ss += real.sigma[k] * real.sigma[k];
        solved++;
      }
    kpi('kSum', f2(ss) + ' bpm²', 'Σσ² over ' + solved + ' solved corner' + (solved === 1 ? '' : 's'), '');
    /* r of EVERY pair the night solved. ∅ a pair with no r reads `—` and does not warn; it is not a 1. */
    const PR = pairsOf(NM),
      rOfPair = (p) => (real.pairR && Number.isFinite(real.pairR[p.key]) ? real.pairR[p.key] : null);
    kpi('kR', PR.map((p) => f2(rOfPair(p))).join(' · '), 'r ' + PR.map((p) => p.label.replace(' − ', '·')).join(' · '), PR.some((p) => rOfPair(p) != null && rOfPair(p) < 0.5) ? 'warn' : '');
    const conf = derive && derive.conf;
    const ce = $('kConf');
    if (ce) ce.textContent = conf ? NM.map((k) => SHORT[k] + ' ' + f2(conf[k])).join(' · ') : '—';
    drawSeries(real, derive);
    drawSigma(real, derive);
    drawDiffs(real, derive);
    drawRunning(real, derive);
    drawTau(derive, real);
    drawTriangle(real);
    for (const id of CARDS) fillCard(id);
    badgeAll(real);
  }
  // ── the house Chart wrapper (mirrors HRVDex's mkChart; engine = hrvdex-chart.js) ───────────
  const charts = {};
  function mkChart(id, labels, datasets, opts) {
    opts = opts || {};
    const canvas = $(id);
    if (!canvas || typeof Chart === 'undefined') return;
    if (charts[id]) charts[id].destroy();
    charts[id] = new Chart(canvas, {
      type: opts.type || 'line',
      data: { labels: labels, datasets: datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        plugins: { legend: Object.assign({ labels: { color: MUT, font: { size: 10 }, boxWidth: 12 } }, opts.legend || {}) },
        scales: {
          x: Object.assign({ ticks: { color: DIM, maxTicksLimit: opts.maxTicks || 8, font: { size: 9 } }, grid: { color: GRIDC } }, opts.xAxis || {}),
          y: Object.assign({ ticks: { color: MUT, font: { size: 9 } }, grid: { color: GRIDC } }, opts.yAxis || {})
        },
        elements: { point: { radius: 0 } }
      }
    });
  }
  // FIGURE 1 — every solved corner over the night (per-minute bins from the worker; a bin with no
  // overlap is null, which the engine draws as a gap, not a bridge)
  function drawSeries(real, derive) {
    const m = derive && derive.minute;
    if (!m || !m.sec || !m.sec.length) {
      setEmpty('cSeries', 'no per-minute series returned by the worker' + deriveTail(derive), true);
      return;
    }
    const labels = m.sec.map(utcHM);
    mkChart(
      'ch_series',
      labels,
      cornersOf(real).map((k) => ({ label: DEV[k].name + ' · ' + DEV[k].kind, data: m[k], borderColor: DEV[k].col, borderWidth: 1.5, pointRadius: 0, fill: false })),
      { maxTicks: 9, yAxis: { title: { display: true, text: 'HR (bpm)' } } }
    );
    const sub = $('sSeries');
    if (sub) sub.textContent = utcHM(m.sec[0]) + ' – ' + utcHM(m.sec[m.sec.length - 1]) + ' floating wall-clock · ' + m.sec.length + ' one-minute bins · ' + real.n + ' aligned seconds';
  }
  /* FIGURE 2 — every pairwise difference the hat decomposes. A pair line takes the FIRST device's colour
     and the SECOND device's dash pattern, so each device keeps its one colour on every chart. */
  function drawDiffs(real, derive) {
    const m = derive && derive.minute;
    if (!m || !m.sec || !m.sec.length) {
      setEmpty('cDiff', 'no per-minute series returned by the worker' + deriveTail(derive), true);
      return;
    }
    const PR = pairsOf(cornersOf(real));
    let Y = 0;
    for (const p of PR) for (const v of m[p.key] || []) if (v != null && Math.abs(v) > Y) Y = Math.abs(v);
    Y = Math.max(3, Math.ceil(Y * 1.1));
    const sd = derive.pairSd || {};
    mkChart(
      'ch_diff',
      m.sec.map(utcHM),
      PR.map((p) => ({
        label: p.label + ' · sd ' + f2(sd[p.key]) + ' bpm',
        data: m[p.key] || [],
        borderColor: DEV[p.a].col,
        borderDash: DASH[p.b],
        borderWidth: 1.2,
        pointRadius: 0,
        fill: false
      })),
      { maxTicks: 9, yAxis: { min: -Y, max: Y, title: { display: true, text: 'difference (bpm)' } } }
    );
  }
  // FIGURE 4 — running σ̂ over cumulative overlap; a null prefix is a gap
  function drawRunning(real, derive) {
    const run = (derive && derive.running) || [];
    if (!run.length) {
      setEmpty('cRun', 'no running hat returned by the worker' + deriveTail(derive), true);
      return;
    }
    mkChart(
      'ch_running',
      run.map((r) => Math.round(r.n / 60) + ' min'),
      cornersOf(real).map((k) => ({
        label: DEV[k].name + (k === 'h10' && real.h10Unreliable ? ' (nulled)' : ''),
        data: run.map((r) => (r[k] == null ? null : r[k])),
        borderColor: DEV[k].col,
        borderWidth: 1.6,
        pointRadius: 0,
        fill: false
      })),
      { maxTicks: 8, yAxis: { min: 0, title: { display: true, text: 'σ̂ (bpm)' } } }
    );
  }
  // ── SVG helpers (the house norm for non-time-series figures) ──────────────────────────────
  const svgEl = (tag, attrs, inner) =>
    '<' +
    tag +
    Object.keys(attrs || {})
      .map((a) => ' ' + a + '="' + esc(attrs[a]) + '"')
      .join('') +
    (inner == null ? '/>' : '>' + inner + '</' + tag + '>');
  function niceTicks(max, n) {
    const raw = max / n,
      p = Math.pow(10, Math.floor(Math.log10(raw))),
      f = raw / p,
      step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p,
      out = [];
    for (let v = 0; v <= max + 1e-9; v += step) out.push(+v.toFixed(6));
    return out;
  }
  // FIGURE 3 — σ̂ ± 95 % CI per corner, with the corpus median and the literature σ-equivalent as
  // labelled marks. Reference marks are context; a gated corner is drawn as an absence.
  function drawSigma(real, derive) {
    const host = $('svg_sigma');
    if (!host) return;
    // viewBox sized to the 2fr column it lives in (~440 px at 1440), so 11 px labels render at ~11 px —
    // a wider box scales the whole figure down and the marks become unreadable
    const W = 440,
      L = 100,
      R = 22,
      T = 26,
      rowH = 66,
      NM = cornersOf(real),
      H = T + rowH * NM.length + 34;
    /* THE TWO POOLED MARKS COME FROM THE PUBLISHED RECORD, never from a constant in this file: the
       median hat σ̂ over its nights (dashed) and the median σ measured against the firmware-RR
       reference (solid). The distance between them is the hat's own bias on that corner over that
       population. §∅: no record, no marks — the caption says the record did not load. */
    const ref = (k, f) => (TCHMED && TCHMED[k] && Number.isFinite(TCHMED[k][f]) ? TCHMED[k][f] : null);
    let max = 1;
    for (const k of NM) {
      if (real.sigma[k] != null) max = Math.max(max, real.sigma[k]);
      const ci = derive && derive.ci && derive.ci[k];
      if (ci) max = Math.max(max, ci.hi);
      max = Math.max(max, ref(k, 'classic') || 0, ref(k, 'trueSd') || 0);
    }
    const cap = $('sSigma');
    if (cap) {
      const bt = derive && derive.boot;
      /* `samples`, not `s`: the worker counts the block and every τ_int in indices of the SHARED
         seconds, and one index is one second only where that overlap has no gap (Tern batch 12, S-3). */
      const tauTxt = (v) => (Number.isFinite(v) ? v.toFixed(0) + ' samples' : '—');
      /* textContent, not a sink: the bootstrap's badge already rides this figure's series strip
         (seriesBadges('cSigma')), and a chart caption is not a badge site (§🎫). */
      cap.textContent =
        'Block bootstrap · 400 resamples · ' +
        (bt
          ? 'block ' +
            bt.blockSamples +
            ' samples of the three-way overlap (1 Hz, so a sample is a second only where that overlap has no gap) = 2 × the largest τ_int of the ' +
            pairsOf(NM).length +
            ' differences (' +
            pairsOf(NM)
              .map((p) => p.label + ' ' + tauTxt(bt.tauIntSamples ? bt.tauIntSamples[p.key] : null))
              .join(' · ') +
            (bt.capped ? ', one still positive at the 900 s cap — the real memory is longer and the CI is still too narrow' : '') +
            '), floor 30 s, at most n / 20' +
            (Number.isFinite(bt.nEff) ? ' · n_eff ≈ ' + Math.round(bt.nEff) : '')
          : 'block length not reported — the CI used no data-derived block') +
        ' · pooled marks: ' +
        (tchPop() || 'REFUSED — the published record did not load');
    }
    max = Math.ceil(max * 1.15 * 2) / 2;
    const x = (v) => L + (v / max) * (W - L - R);
    let s = '';
    for (const t of niceTicks(max, 5)) {
      s += svgEl('line', { x1: x(t), x2: x(t), y1: T, y2: H - 30, stroke: GRIDC, 'stroke-width': 1 });
      s += svgEl('text', { x: x(t), y: H - 12, fill: MUT, 'font-size': 10, 'text-anchor': 'middle', 'font-family': 'ui-monospace,monospace' }, t.toFixed(1));
    }
    s += svgEl('text', { x: x(max), y: H - 12, fill: DIM, 'font-size': 9, 'text-anchor': 'end', 'font-family': 'ui-monospace,monospace', dy: 12 }, 'σ (bpm)');
    NM.forEach((k, i) => {
      const cy = T + rowH * i + rowH / 2,
        d = DEV[k];
      s += svgEl('text', { x: 8, y: cy - 4, fill: d.col, 'font-size': 11, 'font-weight': 700, 'font-family': 'inherit' }, d.name);
      s += svgEl('text', { x: 8, y: cy + 11, fill: MUT, 'font-size': 10, 'font-family': 'inherit' }, d.kind);
      // pooled marks — tags stack BELOW the row (hat, then reference) so neither collides with the value label above the dot
      const rh = ref(k, 'classic'),
        rt = ref(k, 'trueSd');
      if (rh != null) {
        s += svgEl('line', { x1: x(rh), x2: x(rh), y1: cy - 18, y2: cy + 18, stroke: '#aab8cc', 'stroke-width': 1.5, 'stroke-dasharray': '3 3' });
        s += svgEl('text', { x: x(rh), y: cy + 27, fill: MUT, 'font-size': 9, 'text-anchor': 'middle', 'font-family': 'ui-monospace,monospace' }, 'hat ' + rh.toFixed(2));
      }
      if (rt != null) {
        s += svgEl('line', { x1: x(rt), x2: x(rt), y1: cy - 18, y2: cy + 18, stroke: '#e6edf6', 'stroke-width': 2 });
        s += svgEl('text', { x: x(rt), y: cy + 38, fill: MUT, 'font-size': 9, 'text-anchor': 'middle', 'font-family': 'ui-monospace,monospace' }, (k === 'h10' ? 'ref ≥' : 'ref ') + rt.toFixed(2));
      }
      const sig = real.sigma[k];
      if (sig == null) {
        s += svgEl('text', { x: x(max / 2), y: cy + 5, fill: FLAG, 'font-size': 16, 'font-weight': 700, 'text-anchor': 'middle', 'font-family': 'ui-monospace,monospace' }, '—');
        s += svgEl('text', { x: x(max / 2) + 16, y: cy + 4, fill: FLAG, 'font-size': 10, 'font-family': 'inherit' }, whyNoSigma(real, k));
        return;
      }
      const ci = derive && derive.ci && derive.ci[k];
      if (ci) {
        s += svgEl('rect', { x: x(ci.lo), y: cy - 5, width: Math.max(1, x(ci.hi) - x(ci.lo)), height: 10, rx: 5, fill: rgba(k, 0.28) });
        s += svgEl('line', { x1: x(ci.lo), x2: x(ci.lo), y1: cy - 9, y2: cy + 9, stroke: d.col, 'stroke-width': 1.5 });
        s += svgEl('line', { x1: x(ci.hi), x2: x(ci.hi), y1: cy - 9, y2: cy + 9, stroke: d.col, 'stroke-width': 1.5 });
      }
      s += svgEl('circle', { cx: x(sig), cy: cy, r: 6.5, fill: d.col, stroke: '#0b0f14', 'stroke-width': 2 });
      s += svgEl(
        'text',
        { x: x(sig), y: cy - 12, fill: '#e6edf6', 'font-size': 11, 'font-weight': 700, 'text-anchor': 'middle', 'font-family': 'ui-monospace,monospace' },
        f2(sig) + (ci ? ' [' + f2(ci.lo) + '–' + f2(ci.hi) + ']' : '')
      );
    });
    host.innerHTML = svgEl('svg', { class: 'chart-svg', viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': 'per-corner sigma with confidence interval, corpus median and literature marks' }, s);
    const svgNode = host.querySelector('svg');
    if (svgNode) svgNode.setAttribute('aria-label', 'per-corner sigma with confidence interval, pooled hat median and pooled reference sigma');
  }
  /* FIGURE 5 — σ̂ AGAINST AVERAGING TIME. One row per τ, one column per corner. White per-second
     error falls as 1/√τ, so the white expectation σ̂(1 s)/√τ sits in brackets beside each value: a
     corner that stays well above it at τ ≥ 30 s carries slow error (drift, or a smoothing window the
     other two devices do not share), which the single 1 s σ̂ cannot separate from noise. A τ with
     fewer than 30 whole chunks is an absence, never a σ̂ from too few means. */
  function drawTau(derive, real) {
    const NM = cornersOf(real);
    const host = $('tTau');
    if (!host) return;
    const rows = derive && derive.tau;
    if (!rows || !rows.length) {
      host.innerHTML = '<p class="ts-noev">σ̂(τ) not reported by this worker.</p>';
      return;
    }
    const base = rows.find((r) => r.tau === 1) || null;
    /* Built as DOM nodes with textContent, so the table adds no `innerHTML` sink. */
    const mk = (tag, text, cls) => {
      const e = document.createElement(tag);
      if (text != null) e.textContent = text;
      if (cls) e.className = cls;
      return e;
    };
    const table = mk('table', null, 'ts-tau');
    const hr = table.appendChild(mk('thead')).appendChild(mk('tr'));
    hr.appendChild(mk('th', 'τ'));
    hr.appendChild(mk('th', 'chunks'));
    for (const k of NM) hr.appendChild(mk('th', DEVNAME[k])).style.color = DEV[k].col;
    const tb = table.appendChild(mk('tbody'));
    for (const r of rows) {
      const tr = tb.appendChild(mk('tr'));
      tr.appendChild(mk('td', r.tau + ' s'));
      tr.appendChild(mk('td', String(r.n)));
      for (const k of NM) {
        if (r[k] == null) {
          tr.appendChild(mk('td', r.n < 30 ? 'n < 30' : 'neg', 'ts-tau-abs'));
          continue;
        }
        const td = tr.appendChild(mk('td', f2(r[k])));
        const w = base && base[k] != null ? base[k] / Math.sqrt(r.tau) : null;
        if (r.tau > 1 && w != null) td.appendChild(mk('span', ' (' + f2(w) + ')', 'ts-tau-w'));
      }
    }
    host.replaceChildren(table);
  }
  /* CORRELATION POLYGON — one vertex per solved corner, r on every edge and diagonal; width follows
     |r|; a null r is a dashed grey edge. Three corners draw the triangle this figure always was. */
  function drawTriangle(real) {
    const host = $('svg_tri');
    if (!host) return;
    const NM = cornersOf(real),
      N = NM.length;
    const W = 460,
      H = 290,
      cx = W / 2,
      cy = H / 2 + (N === 3 ? 18 : 6),
      Rr = 96;
    const pos = {};
    NM.forEach((k, i) => {
      const a = -Math.PI / 2 + (2 * Math.PI * i) / N;
      pos[k] = [cx + Rr * 1.12 * Math.cos(a), cy + Rr * Math.sin(a)];
    });
    let s = '';
    for (const p of pairsOf(NM)) {
      const r = real.pairR && Number.isFinite(real.pairR[p.key]) ? real.pairR[p.key] : null,
        a = pos[p.a],
        b = pos[p.b];
      s += svgEl('line', {
        x1: a[0],
        y1: a[1],
        x2: b[0],
        y2: b[1],
        stroke: r == null ? MUT : 'rgba(230,237,246,.55)',
        'stroke-width': r == null ? 1 : 1 + 5 * Math.abs(r),
        'stroke-dasharray': r == null ? '5 5' : '0'
      });
      /* A diagonal crosses the centre where every other diagonal does, so its label sits a third of the
         way along instead of at the midpoint. */
      const ia = NM.indexOf(p.a),
        ib = NM.indexOf(p.b),
        edge = (ib - ia) % N === 1 || (ia - ib + N) % N === 1,
        t = edge ? 0.5 : 0.32;
      const mx = a[0] + (b[0] - a[0]) * t,
        my = a[1] + (b[1] - a[1]) * t;
      s += svgEl('rect', { x: mx - 30, y: my - 10, width: 60, height: 18, rx: 9, fill: '#0f141b' });
      s += svgEl(
        'text',
        { x: mx, y: my + 4, fill: r == null ? FLAG : r < 0.5 ? '#FFB84D' : '#e6edf6', 'font-size': 11, 'text-anchor': 'middle', 'font-family': 'ui-monospace,monospace' },
        'r ' + f2(r)
      );
    }
    for (const k of NM) {
      const p = pos[k],
        dx = p[0] - cx,
        dy = p[1] - cy,
        len = Math.hypot(dx, dy) || 1;
      s += svgEl('circle', { cx: p[0], cy: p[1], r: 23, fill: DEV[k].col }); // r ≥ half of "O2Ring" at 10 px mono, so the label stays inside
      s += svgEl('text', { x: p[0], y: p[1] + 4, fill: '#0b0f14', 'font-size': 10, 'font-weight': 700, 'text-anchor': 'middle', 'font-family': 'ui-monospace,monospace' }, SHORT[k]);
      s += svgEl(
        'text',
        { x: p[0] + (dx / len) * 34, y: p[1] + (dy / len) * 34 + 4, fill: MUT, 'font-size': 10, 'text-anchor': 'middle', 'font-family': 'ui-monospace,monospace' },
        'σ̂ ' + f2(real.sigma[k])
      );
    }
    host.innerHTML = svgEl('svg', { class: 'chart-svg', viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': 'pairwise correlation polygon over ' + N + ' corners' }, s);
  }
  // ── exports ────────────────────────────────────────────────────────────────
  function dl(name, blob) {
    const u = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = u;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(u), 1000);
  }
  const stamp = () => 'sensor-trio-night-' + (RESULT.night || 'night');
  function dlCanvas(id, tag) {
    const c = $(id);
    if (!c || !RESULT.real || RESULT.real.skip) return;
    c.toBlob((b) => b && dl(stamp() + '-' + tag + '.png', b));
  }
  function dlSvg(hostId, tag) {
    const h = $(hostId);
    if (!h || !h.innerHTML) return;
    dl(stamp() + '-' + tag + '.svg', new Blob(['<?xml version="1.0" encoding="UTF-8"?>\n' + h.innerHTML.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ')], { type: 'image/svg+xml' }));
  }
  function exportJson() {
    if (!RESULT.real) return;
    const real = RESULT.real,
      dv = RESULT.derive;
    const out = {
      tool: 'sensor-trio-night',
      night: RESULT.night,
      skip: !!real.skip,
      reason: real.skip ? real.reason || null : null,
      clockStep: clockStepOut(real.clockStep),
      seamFiles: real.seamFiles || null,
      n: real.n == null ? null : real.n,
      source: real.source || null,
      sourceRefused: real.sourceRefused || null,
      unknownBlocker: real.unknownBlocker ?? null,
      polarity: real.polarity || null,
      sigma: real.sigma || null,
      ci: dv ? dv.ci : null,
      neg: real.neg == null ? null : real.neg,
      /* why each null corner of `sigma` is null, in the worker's own words */
      cornerReason: real.cornerReason || null,
      h10Unreliable: !!real.h10Unreliable,
      h10Fault: real.h10Fault || null,
      /* The consensus flag travels in the export too, so a reader holds the per-night share and its
         population without re-running the night. ∅ null when the night carried no beat reference. */
      consensusFlag: real.reference && real.reference.ok && real.reference.consensus ? real.reference.consensus : null,
      rHV: real.rHV == null ? null : real.rHV,
      rHO: real.rHO == null ? null : real.rHO,
      rVO: real.rVO == null ? null : real.rVO,
      /* the corner set this night solved, what was absent or dropped and why, and r of every pair */
      corners: cornersOf(real),
      absent: real.absent || null,
      dropped: real.dropped || null,
      estimator: real.estimator || null,
      pairR: real.pairR || null,
      pairSd: dv ? dv.pairSd : null,
      conf: dv ? dv.conf : null,
      running: dv ? dv.running : null,
      coverage: real.coverage || null,
      tau: dv ? dv.tau : null,
      boot: dv ? dv.boot : null,
      reference: {
        record: TCHFILE,
        population: tchPop(),
        hatMedian: TCHMED ? { h10: TCHMED.h10?.classic ?? null, verity: TCHMED.verity?.classic ?? null, o2: TCHMED.o2?.classic ?? null } : null,
        referenceSigma: TCHMED ? { h10: TCHMED.h10?.trueSd ?? null, verity: TCHMED.verity?.trueSd ?? null, o2: TCHMED.o2?.trueSd ?? null } : null,
        literature: LIT_NOTE,
        note: 'pooled references, not inputs (LITERATURE-USE-POLICY §2); null when the published record did not load'
      }
    };
    dl(stamp() + '.json', new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' }));
  }
  // ── wiring ─────────────────────────────────────────────────────────────────
  /* THE HERO CARDS (one per corner) SHARE THE ROW, AND THEIR SENTENCES WRAP. The shared sheet sets `.m-unit` to one
     line with an ellipsis, which suits a KPI unit. A hero unit is a sentence ("measured on this night
     against the beat reference · the hat said 4.50"), and a `1fr` column cannot shrink below its
     content, so the row grew past the page and pushed the O2Ring card off the right edge (owner
     screenshot, night 2026-11-24). The page's own sheet is a build output, so the rule rides this file. */
  const HERO_CSS =
    '.ts-heroes{grid-template-columns:repeat(' +
    CORNERS.length +
    ',minmax(0,1fr))}' +
    '.ts-heroes .metric-hero{min-width:0}' +
    '.ts-heroes .m-unit{white-space:normal;overflow:visible;text-overflow:clip;overflow-wrap:anywhere}' +
    '@media (max-width:1100px){.ts-heroes{grid-template-columns:minmax(0,1fr)}}';
  document.addEventListener('DOMContentLoaded', () => {
    const heroCss = document.createElement('style');
    heroCss.setAttribute('data-hero-wrap', '');
    heroCss.textContent = HERO_CSS;
    document.head.appendChild(heroCss);
    /* COPY THE LIST BEFORE THE RESET. `e.target.files` is LIVE: `value = ''` empties it, and the ingest
       awaits a row read per file, so it saw one file and then an empty list (2026-11-03: 11 files handed
       over, "indexed from 0 file(s) · 0 eligible"). The reset stays, so the same pick fires again. */
    const onPick = (e) => {
      const list = Array.from(e.target.files || []);
      if (list.length) void ingestFiles(list);
      e.target.value = '';
    };
    if ($('folderInput')) $('folderInput').addEventListener('change', onPick);
    if ($('fileInput')) $('fileInput').addEventListener('change', onPick);
    const drop = $('dropCard');
    if (drop) {
      drop.addEventListener('dragover', (e) => {
        e.preventDefault();
        drop.classList.add('ts-over');
      });
      drop.addEventListener('dragleave', () => drop.classList.remove('ts-over'));
      drop.addEventListener('drop', (e) => {
        e.preventDefault();
        drop.classList.remove('ts-over');
        if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) void ingestFiles(Array.from(e.dataTransfer.files));
      });
    }
    const nav = $('nightNav');
    if (nav)
      nav.addEventListener('click', (e) => {
        const it = e.target.closest && e.target.closest('.sb-item[data-k]');
        if (!it || it.classList.contains('ts-dim')) return;
        SELECTED = it.getAttribute('data-k');
        renderNightNav();
        if (!RUNNING) solve(NIGHTS[SELECTED]);
      });
    if ($('procBtn'))
      $('procBtn').addEventListener('click', () => {
        if (RUNNING) return; // the monitor presses this once the button enables; a run already in flight is the answer
        const nt = SELECTED && NIGHTS[SELECTED];
        if (!nt || !eligible(nt)) {
          setStatus('idle', 'pick an eligible night first');
          return;
        }
        solve(nt);
      });
    const bind = (id, fn) => {
      if ($(id)) $(id).addEventListener('click', fn);
    };
    bind('dlSeries', () => dlCanvas('ch_series', 'series'));
    bind('dlDiff', () => dlCanvas('ch_diff', 'diffs'));
    bind('dlRun', () => dlCanvas('ch_running', 'running'));
    bind('dlSigma', () => dlSvg('svg_sigma', 'sigma'));
    bind('dlJson', exportJson);
    setStatus('idle', 'waiting for a night');
  });
})();
