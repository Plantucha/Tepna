/*
 * signal-frame.js — Tepna canonical intermediate (CORE, the fourth layer)
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0 (the "License"); you may not
 * use this file except in compliance with the License. See the LICENSE and
 * NOTICE files at the project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * ────────────────────────────────────────────────────────────────────────
 * The ONLY thing DSP should consume: a Clock-Contract-normalized, signal-typed,
 * provenance-stamped frame (see SIGNAL-ADAPTER-AND-FRONTIER brief §2.2).
 *   · toSignalFrame(type, raw, ctx) — thin normalizer mapping a node's ad-hoc
 *     parser output (e.g. parseRRInput's {vals,t0Ms,offsetMin,tsMs,usable,reason})
 *     onto the SignalFrame shape + stamps provenance incl. DexKernel.HASH.
 *   · validateFrame(frame) → {ok, errors[], warnings[]} — the schema authority for §2.2.
 *
 * INVARIANTS (CLAUDE.md + brief §5/§6): a missing value is `null`, NEVER
 * fabricated. t0Ms obeys the floating wall-clock law (read back only via getUTC*).
 * `sqi` and any downstream `conf` stay SEPARATE axes — never folded together. A
 * frame with no usable signal is usable:false + a human `reason`, never an
 * empty/fabricated frame. DOM-free; loadable in node:vm.
 *
 * IRREGULAR-tsMs CONTRACT (SIGNAL-ADAPTER-FOLLOWUPS-II §6 — CGM/HRV spot-reads).
 * A `kind:'samples'` frame may be sampled either regularly (carries `fs > 0`) OR
 * irregularly (carries per-sample `tsMs[]`, no `fs` — the CGM / Welltory-HRV case).
 * Whenever a usable frame of EITHER kind carries `tsMs[]`, validateFrame guarantees
 * EXACTLY (SF-1, Tern batch 95): (a) `tsMs.length` equals the payload length;
 * (b) non-finite entries are skipped (a missing stamp is its own gap, not a
 * fabrication); (c) `t0Ms` is the first finite stamp, never fabricated; (d) gaps and
 * equal stamps are allowed. A backwards step is REJECTED on a samples frame (floating
 * `tMs` only ever advances — Clock Contract §1). On an intervals frame it is COUNTED
 * in `warnings[]` and passes: the Polar Sensor Logger writes a stamp ~2 s back after a
 * missed beat, and the intervals, not the stamps, carry the beat sequence.
 * PAYLOAD (SF-1 F1): a numeric payload holds finite numbers or null; a row payload
 * holds plain objects, and their key values are NOT checked; any other object (the
 * PPG channel container) is outside the member check. A declared `fs` is a finite
 * number > 0 (F3). OxyDex (1 Hz nominal, drops/repeats) and GlucoDex (CGM, ~5 min
 * cadence) both rely on this; the rule is enforced below + tested.
 * ──────────────────────────────────────────────────────────────────────── */
/**
 * @typedef {Object} SignalFrameProvenance
 * @property {string|null}  adapter     registered adapter id that produced the frame
 * @property {string|null}  vendor      human vendor/app name
 * @property {string|null}  device      device model, when known
 * @property {string[]|null} files      PHI-scrubbed source filename token(s) (EXPORT-IDENTITY §2.2)
 * @property {string|null}  sourceFormat parser's detected sub-format (e.g. 'rr'|'ppi')
 * @property {string|null}  kernelHash  DexKernel.HASH at parse time
 * @property {string[]}     warnings    non-fatal notes
 *
 * @typedef {Object} SignalFrameCounts   what the interval parser removed, each null when unreported
 * @property {number|null} nRaw       intervals the parser read
 * @property {number|null} nUsable    intervals inside the physiological range
 * @property {number|null} nBlocked   intervals the parser blocked as artifacts
 * @property {number|null} timeRatio  summed intervals over the stamped span
 * @property {number|null} nZeroIn    intervals of 0 ms or less the parser removed
 * @property {number|null} nCellUnread  rows whose interval cell held no number
 * @property {boolean|null} blockerColumnAbsent  true = no blocker column was read, so nBlocked 0 is not a measured zero
 *
 * @typedef {Object} SignalFrame   The ONLY thing DSP should consume (brief §2.2).
 * @property {('rr'|'ecg'|'spo2'|'cgm'|'eeg'|'flow'|'hr'|'acc'|'hrv')} signalType  a SignalSpec key
 * @property {('intervals'|'samples')} kind
 * @property {number[]|null} intervals  ms — present when kind='intervals'
 * @property {number[]|null} [removedBefore]  indices in intervals[] with a removed beat just before them; [] = none, null = not reported
 * @property {Float32Array|number[]|null} samples  present when kind='samples'
 * @property {number|null}  fs          Hz — required for kind='samples', else null
 * @property {number|null}  t0Ms        floating wall-clock ms of first valid sample (null = unknown, NEVER fabricated)
 * @property {number|null}  offsetMin   minutes east of UTC, or null (no zone in source)
 * @property {number[]|null} tsMs       per-sample/interval absolute floating ms, when stamped
 * @property {number|null}  sqi         0..1 signal-quality, or null — SEPARATE axis from conf
 * @property {boolean}      usable
 * @property {string|null}  reason      human string when usable=false
 * @property {SignalFrameCounts|null} counts  the parser's removal counts; null for a samples frame
 * @property {string|null}  contentId   EXPORT-IDENTITY §2.1: optional content-addressed recording digest
 *                                      (12 hex chars), identity-free, deterministic; null = no usable payload
 * @property {SignalFrameProvenance} provenance
 */
(function (root) {
  'use strict';

  function _kernelHash() {
    try {
      return (root.DexKernel && root.DexKernel.HASH) || null;
    } catch {
      return null;
    }
  }
  function _spec(type) {
    return root.SignalSpec ? root.SignalSpec[type] : null;
  }

  /* ──────────────────────────────────────────────────────────────────────
   * EXPORT-IDENTITY (EXPORT-IDENTITY-2026-06-27-BRIEF §2) — two ingest-boundary
   * privacy primitives, both ADDITIVE on the FROZEN ganglior schema, both 100%
   * local, both identity-free, neither fabricating over an absent recording:
   *   · computeContentId(frame) — a deterministic content-addressed digest of the
   *     SIGNAL (signalType|t0Ms|kind|payload), NOT of any name/serial. Same
   *     recording → same id; viewer-TZ-independent (folds the numeric floating
   *     t0Ms, never a Date); filename-independent (provenance is NOT folded). It
   *     is a privacy-neutral dedup/citation handle — the RIGHT tool vs a serial
   *     counter or a patient/device id (brief §0). 48-bit (12 hex) is ample for
   *     a local dedup key; this is a collision-RESISTANT handle, not a crypto MAC.
   *   · scrubFilename(name) — strips the PHI/identity from a source filename
   *     (patient name, device serial, dates, hex/MAC ids), keeping ONLY the
   *     diagnostic fragments a consumer needs: vendor family + lane tag
   *     (_RR/_ECG/_PPG…) + extension. Closes the live leak that raw filenames
   *     ("Jane_Smith_2026-06-12_RR.txt") ride inside every export (brief §1).
   * crypto.subtle is async + absent from the node:vm sandbox, so this uses a
   * sync, dependency-free cyrb53 fold — stable on Node and the browser alike.
   * ────────────────────────────────────────────────────────────────────── */
  function _h53Init(seed) {
    return { h1: 0xdeadbeef ^ seed, h2: 0x41c6ce57 ^ seed };
  }
  function _h53Str(st, str) {
    for (var i = 0, ch; i < str.length; i++) {
      ch = str.charCodeAt(i);
      st.h1 = Math.imul(st.h1 ^ ch, 2654435761);
      st.h2 = Math.imul(st.h2 ^ ch, 1597334677);
    }
  }
  function _h53Hex(st) {
    var h1 = Math.imul(st.h1 ^ (st.h1 >>> 16), 2246822507) ^ Math.imul(st.h2 ^ (st.h2 >>> 13), 3266489909);
    var h2 = Math.imul(st.h2 ^ (st.h2 >>> 16), 2246822507) ^ Math.imul(st.h1 ^ (st.h1 >>> 13), 3266489909);
    var a = (h2 >>> 0).toString(16),
      b = (h1 >>> 0).toString(16);
    while (a.length < 8) a = '0' + a;
    while (b.length < 8) b = '0' + b;
    return (a + b).slice(0, 12);
  }
  // Fold a numeric payload into the running hash. Handles number[], typed arrays
  // (Int16/Float32…), arrays of {tMs,v}/{_tMs…} objects, and the packed PPG
  // {ch:[F32×3],…} object — every shape toSignalFrame may carry. Large arrays walk
  // with a deterministic stride (cap CAP) so cost stays bounded; the exact length
  // and the tail element are always folded, so length/last-element changes never
  // hide behind the stride. Object keys are folded in SORTED order (deterministic).
  function _fold(st, v, depth) {
    if (v == null || depth > 4) return;
    var t = typeof v;
    if (t === 'number') {
      _h53Str(st, isFinite(v) ? ',' + v : ',~');
      return;
    }
    if (t === 'boolean' || t === 'string') {
      _h53Str(st, '|' + v);
      return;
    }
    if (Array.isArray(v) || (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView(v))) {
      var n = /** @type {any} */ (v).length;
      _h53Str(st, '#' + n + ':');
      var CAP = 4096,
        stride = n > CAP ? Math.floor(n / CAP) : 1;
      for (var i = 0; i < n; i += stride) _fold(st, v[i], depth + 1);
      if (stride > 1) _fold(st, v[n - 1], depth + 1);
      return;
    }
    if (t === 'object') {
      var keys = [];
      for (var k in v) if (Object.prototype.hasOwnProperty.call(v, k)) keys.push(k);
      keys.sort();
      for (var j = 0; j < keys.length; j++) {
        _h53Str(st, '.' + keys[j]);
        _fold(st, v[keys[j]], depth + 1);
      }
    }
  }
  // Deterministic, identity-free recording digest — null when there is no usable
  // payload (honest absence, never a fabricated id for an empty/absent recording).
  function computeContentId(frame) {
    if (!frame || frame.usable !== true) return null;
    var payload = frame.kind === 'intervals' ? frame.intervals : frame.samples;
    if (payload == null) return null;
    var len = typeof payload.length === 'number' ? payload.length : payload.n != null ? payload.n : null;
    if (!len) return null;
    var st = _h53Init(0x5d1f);
    _h53Str(st, (frame.signalType || '?') + '|' + (typeof frame.t0Ms === 'number' && isFinite(frame.t0Ms) ? frame.t0Ms : '-') + '|' + frame.kind + '|');
    _fold(st, payload, 0);
    return _h53Hex(st);
  }

  // Diagnostic-only, identity-free filename token (brief §2.2). Built from a
  // WHITELIST of fragments (vendor family + lane tag + extension); everything else
  // — name, date, device serial, MAC/hex id, digit runs — is dropped, not hashed.
  /** @type {[RegExp, string][]} */
  var _VENDOR_SIG = [
    [/polar/i, 'polar'],
    [/o2ring|wellue|viatom/i, 'o2ring'],
    [/welltory/i, 'welltory'],
    [/lingo|libre|abbott/i, 'lingo'],
    [/coospo/i, 'coospo'],
    [/wahoo/i, 'wahoo'],
    [/oura/i, 'oura'],
    [/garmin/i, 'garmin']
  ];
  var _LANE_SIG = /(?:^|[_\-.\s])(RR|PPI|ECG|PPG|HR|ACC|GYRO|MAGN|TEMP|SA2|BRP|PLD|EVE|CSL|SPO2|SDB|MARKER)(?=$|[_\-.\s])/i;
  function scrubFilename(name) {
    var s = String(name == null ? '' : name).replace(/^.*[\\/]/, ''); // drop any path
    var ext = '',
      dot = s.lastIndexOf('.');
    if (dot > 0 && dot > s.length - 8) {
      ext = s
        .slice(dot + 1)
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '');
      s = s.slice(0, dot);
    }
    var frag = [];
    for (var i = 0; i < _VENDOR_SIG.length; i++) {
      if (_VENDOR_SIG[i][0].test(s)) {
        frag.push(_VENDOR_SIG[i][1]);
        break;
      }
    }
    var lane = s.match(_LANE_SIG);
    if (lane) {
      var L = lane[1].toUpperCase();
      frag.push(L === 'SPO2' ? 'SpO2' : L);
    }
    var stem = frag.join('_') || '*'; // nothing diagnostic recognised → scrubbed marker
    return ext ? stem + '.' + ext : stem;
  }
  function _scrubFiles(files) {
    if (files == null) return null;
    if (typeof files === 'string') return [scrubFilename(files)];
    if (typeof files.length === 'number') {
      var out = [];
      for (var i = 0; i < files.length; i++) out.push(scrubFilename(files[i]));
      return out;
    }
    return null;
  }

  // Map a node parser's ad-hoc output onto the canonical SignalFrame shape.
  //   signalType : a SignalSpec key ('rr' | 'ecg' | 'spo2' | 'cgm' | 'eeg' | ...)
  //   raw        : the parser return. RR: {vals|intervals, t0Ms, offsetMin, tsMs,
  //                usable, reason, ...}. Samples: {samples, fs, t0Ms, tsMs, ...}.
  //   ctx        : { adapter, vendor, device, files, warnings } provenance the
  //                adapter knows about itself; merged into frame.provenance.
  function _count(v) {
    return typeof v === 'number' && isFinite(v) && v >= 0 && Math.floor(v) === v ? v : null;
  }
  // SF-1 — a typed array (Float64Array …) is a numeric payload; a DataView is not.
  function _isTyped(v) {
    return typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView(v) && !(typeof DataView !== 'undefined' && v instanceof DataView);
  }

  function toSignalFrame(signalType, raw, ctx) {
    ctx = ctx || {};
    raw = raw || {};
    var spec = _spec(signalType);
    var kind = spec && typeof spec === 'object' ? spec.kind : raw.kind || 'intervals';
    var usable = raw.usable !== undefined ? !!raw.usable : false;

    var frame = {
      signalType: signalType,
      kind: kind,
      intervals: null,
      removedBefore: /** @type {number[]|null} */ (null), // interval frames only — set below
      samples: null,
      fs: null,
      t0Ms: raw.t0Ms === undefined ? null : raw.t0Ms, // null = unknown, never now()
      offsetMin: raw.offsetMin === undefined ? null : raw.offsetMin,
      tsMs: raw.tsMs === undefined ? null : raw.tsMs,
      sqi: raw.sqi === undefined ? null : raw.sqi, // quality-neutral by default; separate axis from conf
      usable: usable,
      reason: raw.reason === undefined ? null : raw.reason, // honesty: human string when usable=false
      counts: /** @type {SignalFrameCounts|null} */ (null), // interval frames only — set below
      provenance: {
        adapter: ctx.adapter || raw.adapter || null,
        vendor: ctx.vendor || null,
        device: ctx.device || null,
        files: _scrubFiles(ctx.files), // EXPORT-IDENTITY §2.2: PHI/identity stripped at the boundary

        sourceFormat: raw.sourceFormat !== undefined ? raw.sourceFormat : null,
        kernelHash: _kernelHash(), // DexKernel.HASH at parse time
        warnings: ctx.warnings || []
      }
    };

    if (kind === 'intervals') {
      var iv = raw.intervals != null ? raw.intervals : raw.vals;
      /* SF-1 F1 (Tern batch 95) — only an array or a typed array is a payload. A string carries a
         `length` too, so `slice` split it into one-character intervals. The gate sees what the
         adapter sent: any other shape stores null, and validateFrame refuses a usable frame over it. */
      frame.intervals = iv && (Array.isArray(iv) || _isTyped(iv)) ? Array.prototype.slice.call(iv) : null;
      /* RA-1 (Tern #26699) — the PLACES of the removed beats travel too. Without them a consumer joined
         the two beats on each side of a removed one, and RMSSD rose with each such pair. An empty list
         is a measured "none"; a parser that reports no list leaves null. */
      frame.removedBefore = Array.isArray(raw.removedBefore) ? raw.removedBefore.slice() : null;
      // THE COUNTS THAT SAY HOW MANY INTERVALS THE PARSER REMOVED travel with the intervals it kept
      // (residue 2026-11-08-tosignalframe-drops-the-pulsedex-artifact-counts). The frame used to
      // carry the survivors alone, so a consumer could not tell 300 clean intervals from 300 left
      // over out of 3000. A count the parser did not report is null, never 0 (§∅).
      frame.counts = {
        nRaw: _count(raw.nRaw),
        nUsable: _count(raw.nUsable),
        nBlocked: _count(raw.nBlocked),
        timeRatio: typeof raw.timeRatio === 'number' && isFinite(raw.timeRatio) ? raw.timeRatio : null,
        nZeroIn: _count(raw.nZeroIn),
        nCellUnread: _count(raw.nCellUnread),
        blockerColumnAbsent: typeof raw.blockerColumnAbsent === 'boolean' ? raw.blockerColumnAbsent : null
      };
    } else if (kind === 'samples') {
      frame.samples = raw.samples != null ? raw.samples : null;
      /* SF-1 F3 — `fs` stores only a number. A blank cell arrived as '' and passed whenever tsMs
         stood. `Number(raw.fs)` would turn '' into 0, so any other value stores null (§∅). */
      frame.fs = typeof raw.fs === 'number' ? raw.fs : null;
    }
    frame.contentId = computeContentId(frame); // EXPORT-IDENTITY §2.1: additive, optional, identity-free
    return frame;
  }

  // Schema authority for §2.2. Returns { ok, errors[] }. Rejects fabrication
  // (undefined/NaN t0Ms), kind/type mismatches, sqi/conf conflation, and a
  // usable frame whose declared payload is absent.
  /** @param {SignalFrame} frame */
  function validateFrame(frame) {
    var errors = [];
    // SF-1 F2 — additive: what the gate counted and did not refuse. Always present, so an empty
    // list is a measured "nothing counted", never a missing field.
    var warnings = [];
    var push = function (m) {
      errors.push(m);
    };
    if (!frame || typeof frame !== 'object') return { ok: false, errors: ['frame is not an object'], warnings: warnings };

    var spec = _spec(frame.signalType);
    /* SPN-1B · report 377 — NAME THE ABSENT DECLARATION, RATHER THAN A BAD TYPE. `_spec` answers null
       over two different facts: a type the registry does not hold, and a realm that carries no
       registry at all. Nine of the eleven bundles that inline this file carry no `signal-spec.js`, so
       every spec-dependent rule below is inert there, and the one message named the frame. Both apps
       that call `validateFrame` carry the registry, so this closes a hole rather than a path. */
    if (!frame.signalType) push('unknown signalType: ' + frame.signalType);
    else if (!root.SignalSpec || typeof root.SignalSpec !== 'object') push('SignalSpec is absent in this realm, so signalType ' + frame.signalType + ' reached no declaration');
    else if (!spec || typeof spec !== 'object') push('unknown signalType: ' + frame.signalType);
    if (frame.kind !== 'intervals' && frame.kind !== 'samples') push('kind must be intervals|samples, got ' + frame.kind);
    if (spec && typeof spec === 'object' && frame.kind && spec.kind !== frame.kind) push('kind ' + frame.kind + ' != SignalSpec.' + frame.signalType + '.kind ' + spec.kind);
    /* SPN-1B · report 377 — THE DECLARED FIELD SET IS A CHECK, NOT A COMMENT. `SignalSpec[type]
       .frameFields` names the fields a frame of that type carries, and no reader held a frame against
       the list, so a frame that lacked one passed as conformant and the suite pinned the ARRAY alone.
       The loop reads the PRESENCE of each key, never its value: a declared field holding `null` is a
       measured absence, which the per-field rules below judge, and a key that is absent altogether is
       a frame the spec does not describe. */
    if (spec && typeof spec === 'object' && Array.isArray(spec.frameFields)) {
      for (var _ff = 0; _ff < spec.frameFields.length; _ff++) {
        var _fname = spec.frameFields[_ff];
        if (!(_fname in frame)) push('frame lacks the field SignalSpec.' + frame.signalType + '.frameFields names: ' + _fname);
      }
    }
    if (typeof frame.usable !== 'boolean') push('usable must be boolean');

    // t0Ms: explicit null OR a finite number — never undefined/NaN (no fabrication, no silent gap).
    if (!('t0Ms' in frame)) push('t0Ms field missing (must be explicit null or a finite number)');
    else if (frame.t0Ms !== null && !(typeof frame.t0Ms === 'number' && isFinite(frame.t0Ms))) push('t0Ms must be null or a finite number, got ' + frame.t0Ms);
    if (frame.offsetMin !== null && frame.offsetMin !== undefined && !(typeof frame.offsetMin === 'number' && isFinite(frame.offsetMin))) push('offsetMin must be null or finite');

    // sqi stays a separate 0..1 axis (or null); never a confidence.
    if (frame.sqi !== null && frame.sqi !== undefined && !(typeof frame.sqi === 'number' && frame.sqi >= 0 && frame.sqi <= 1)) push('sqi must be null or 0..1');

    // contentId (EXPORT-IDENTITY §2.1) is OPTIONAL + additive — accept-but-not-require.
    // When present it must be null or a 12-hex digest; it NEVER blocks an otherwise-valid frame.
    if ('contentId' in frame && frame.contentId !== null && frame.contentId !== undefined && !(typeof frame.contentId === 'string' && /^[0-9a-f]{12}$/.test(frame.contentId)))
      push('contentId must be null or a 12-hex-char string');

    // provenance: audit-first.
    if (!frame.provenance || typeof frame.provenance !== 'object') push('provenance missing');
    else {
      if (!frame.provenance.adapter) push('provenance.adapter missing');
      if (!('kernelHash' in frame.provenance)) push('provenance.kernelHash missing');
    }

    if (frame.usable === false) {
      if (!frame.reason || typeof frame.reason !== 'string') push('usable:false frame must carry a reason string');
    } else if (frame.usable === true) {
      // the declared payload must actually be present + finite.
      if (frame.kind === 'intervals') {
        if (!Array.isArray(frame.intervals) || frame.intervals.length === 0) push('usable intervals frame needs a non-empty intervals[]');
        else if (
          !frame.intervals.every(function (v) {
            return typeof v === 'number' && isFinite(v);
          })
        )
          push('intervals[] has non-finite values');
      } else if (frame.kind === 'samples') {
        if (!frame.samples || frame.samples.length == null || frame.samples.length === 0) push('usable samples frame needs samples');
        else {
          var bad = _badSampleMember(frame.samples);
          if (bad) push(bad);
        }
        // A regularly-sampled signal carries fs>0; an irregularly-sampled one (CGM,
        // HRV summary spot-reads) carries per-sample tsMs instead. One is required.
        var hasFs = typeof frame.fs === 'number' && isFinite(frame.fs) && frame.fs > 0;
        var hasTs = Array.isArray(frame.tsMs) && frame.tsMs.length > 0;
        if (!hasFs && !hasTs) push('usable samples frame needs fs > 0 or per-sample tsMs');
      }
      /* SF-1 F2 (Tern batch 95, Crane #11891) — the stamp checks run for BOTH kinds. The intervals
         frame is the published input to PulseDex.compute (signal-orchestrate.js), and this leg
         never read its tsMs. */
      if (Array.isArray(frame.tsMs) && frame.tsMs.length > 0) {
        var pay = frame.kind === 'intervals' ? frame.intervals : frame.samples;
        if (pay && pay.length != null && frame.tsMs.length !== pay.length) push('tsMs.length ' + frame.tsMs.length + ' must equal the payload length ' + pay.length);
        // Gaps OK, equal stamps (repeats) OK; non-finite entries are skipped (their own gap).
        var _prev = null,
          _first = null,
          _back = 0;
        for (var _i = 0; _i < frame.tsMs.length; _i++) {
          var _t = frame.tsMs[_i];
          if (typeof _t !== 'number' || !isFinite(_t)) continue;
          if (_first === null) _first = _t;
          if (_prev !== null && _t < _prev) _back++;
          _prev = _t;
        }
        if (_first !== null && frame.t0Ms !== _first) push('t0Ms ' + frame.t0Ms + ' must equal the first finite tsMs stamp ' + _first);
        /* A backwards step violates the floating-tMs law, so a samples frame refuses it. An RR
           frame COUNTS it instead: the Polar Sensor Logger writes a stamp about 2 s back after a
           missed beat on 11 of 27 corpus H10 nights, and the captured bytes are immutable. The
           intervals carry the beat sequence, and PulseDex reads them, not the stamps. */
        if (_back) {
          if (frame.kind === 'samples') push('tsMs must be monotonic non-decreasing (gaps allowed, no backwards step)');
          else warnings.push('tsMs steps backwards ' + _back + ' time(s); the intervals stand, the stamps there do not');
        }
      }
    }
    // SF-1 F3 — a declared fs is a finite rate above 0, on either path.
    if (frame.kind === 'samples' && frame.fs != null && !(typeof frame.fs === 'number' && isFinite(frame.fs) && frame.fs > 0))
      push('fs must be null or a finite number > 0, got ' + JSON.stringify(frame.fs));
    return { ok: errors.length === 0, errors: errors, warnings: warnings };
  }

  /* SF-1 F1 (Tern batch 95, Crane #11891) — the samples payload is inspected by its SHAPE, because
     no signal spec names which row keys hold values:
       · a typed array, or an array of primitives: every member is a finite number or null;
       · an array of rows: every member is a plain object. Its key values are NOT checked — an
         OxyDex row carries its stamp `t`, and a Welltory row carries every value as a string;
       · any other object (the PPG channel container { ch, amb, relSec, … }) is outside this check.
     The first bad member is named by index. */
  function _badSampleMember(S) {
    var i;
    if (_isTyped(S)) {
      for (i = 0; i < S.length; i++) if (!isFinite(S[i])) return 'samples[' + i + '] is not a finite number';
      return null;
    }
    if (!Array.isArray(S)) return null;
    var rows = false;
    for (i = 0; i < S.length; i++)
      if (S[i] !== null && S[i] !== undefined) {
        rows = typeof S[i] === 'object';
        break;
      }
    for (i = 0; i < S.length; i++) {
      var v = S[i];
      if (rows) {
        if (!(v && typeof v === 'object' && !Array.isArray(v))) return 'samples[' + i + '] is not a row object, got ' + _show(v);
      } else if (!(v === null || (typeof v === 'number' && isFinite(v)))) return 'samples[' + i + '] is not a finite number or null, got ' + _show(v);
    }
    return null;
  }
  function _show(v) {
    if (v === undefined) return 'undefined';
    if (typeof v === 'number') return String(v);
    var j = JSON.stringify(v);
    return j === undefined ? typeof v : j.length > 24 ? j.slice(0, 24) + '…' : j;
  }

  // A one-line human summary the unifier/OverDex print under each routed file.
  function describeFrame(frame) {
    if (!frame) return 'no frame';
    var v = validateFrame(frame);
    var n = frame.kind === 'intervals' ? (frame.intervals ? frame.intervals.length : 0) : frame.samples ? frame.samples.length : 0;
    var unit = root.SignalSpec ? root.SignalSpec.unitOf(frame.signalType) : null;
    var head = frame.signalType + '/' + frame.kind + ' · ' + n + (unit ? ' ' + unit : '') + ' · ' + (frame.usable ? 'usable' : 'UNUSABLE');
    if (!frame.usable && frame.reason) head += ' — ' + frame.reason;
    if (!v.ok) head += '  [INVALID: ' + v.errors.join('; ') + ']';
    // SF-1 F2 — a counted warning reaches the line the reader sees, so it is never silent.
    if (v.warnings.length) head += '  [NOTE: ' + v.warnings.join('; ') + ']';
    return head;
  }

  var SignalFrame = { toSignalFrame: toSignalFrame, validateFrame: validateFrame, describeFrame: describeFrame, computeContentId: computeContentId, scrubFilename: scrubFilename };
  root.SignalFrame = SignalFrame;
  if (typeof module !== 'undefined' && module.exports) module.exports = SignalFrame;
})(typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : /** @type {any} */ (this));
