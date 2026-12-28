/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   CPAPDex · EDF / EDF+ READER  (cpapdex-edf.js)   — SCAFFOLD / STARTING POINT
   ────────────────────────────────────────────────────────────────────────
   The ONE genuinely new capability in the suite: a pure-JS EDF/EDF+ binary
   decoder. Dependency-free, 100% local, no network. Spec: CPAPDEX-BUILD-BRIEF
   §1 (reader) + §2 (clock mapping). Time obeys CLAUDE.md THE CLOCK CONTRACT:
   EDF carries LOCAL civil time with no zone → floating wall-clock `tMs` via
   Date.UTC(...), read back with getUTC*. offsetMin = null (no zone in EDF).

   This file is a faithful scaffold, not a finished node. It:
     • parses the EDF header + per-signal headers (fixed ASCII offsets)
     • decodes int16 samples → physical units per signal
     • parses EDF+ annotation TALs (EVE/CSL) → {onsetSec,durSec,text,class}
     • maps EDF startdate/starttime → floating t0Ms (Clock Contract §3)
     • tolerates numRecords = -1 and a truncated final record (power-loss)
   It deliberately does NOT compute metrics, emit events, or render — those are
   cpapdex-dsp.js / cpapdex-fusion.js / cpapdex-render.js (clone OxyDex).

   Run the self-test:  node cpapdex-edf.js --selftest
   Exposes: window.CpapEdf = { readEDF, parseEdfClock, parseTAL, classifyAnnotation, annotationBoundary }
   ════════════════════════════════════════════════════════════════════════ */
(function (root) {
  'use strict';

  /* ── small ASCII helpers over a DataView ──────────────────────────────────── */
  function ascii(buf, start, len) {
    var out = '';
    var b = new Uint8Array(buf, start, len);
    for (var i = 0; i < b.length; i++) out += String.fromCharCode(b[i]);
    return out;
  }
  function asciiTrim(buf, start, len) {
    return ascii(buf, start, len)
      .replace(/\u0000+$/, '')
      .trim();
  }
  // The text of a number field ends at the first NUL: some writers pad with NUL, then spaces.
  function numText(buf, start, len) {
    return ascii(buf, start, len).split('\u0000')[0].trim();
  }
  function asciiInt(buf, start, len) {
    // A whole number, or the field is absent: `12x` read as 12. A decimal part of zero is still whole.
    var s = numText(buf, start, len);
    return /^[+-]?\d+(\.0*)?$/.test(s) ? Number(s) : null;
  }
  function asciiNum(buf, start, len) {
    var s = numText(buf, start, len);
    /* THE FULL TEXT IS THE NUMBER, OR THE FIELD IS ABSENT. `parseFloat` stops at the first character that
       it cannot read, so a maximum of `25,5` read as 25 and changed the scale of the signal. It also
       gives Infinity for `1e999` and for the word. `Number` alone would take `0x10`. */
    if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(s)) return null;
    var n = Number(s);
    return isFinite(n) ? n : null;
  }

  /* ════════════════════════════════════════════════════════════════════════
   CLOCK — EDF startdate/starttime → floating tMs  (Clock Contract §2/§3)
   startdate "dd.mm.yy", starttime "hh.mm.ss". EDF year clipping: yy in 85..99
   ⇒ 19xx, else 20xx. No zone in EDF ⇒ offsetMin = null. NEVER new Date()/now().
   Returns { t0Ms, dateAnchorMs, offsetMin } | null  (null on unparseable header).
   ════════════════════════════════════════════════════════════════════════ */
  function parseEdfClock(startdate, starttime) {
    var d = /^(\d{2})\.(\d{2})\.(\d{2})$/.exec(String(startdate || '').trim());
    var t = /^(\d{2})\.(\d{2})\.(\d{2})$/.exec(String(starttime || '').trim());
    if (!d || !t) return null;
    var yy = +d[3],
      mo = +d[2],
      dd = +d[1];
    var hh = +t[1],
      mi = +t[2],
      ss = +t[3];
    var year = yy >= 85 ? 1900 + yy : 2000 + yy; // EDF clipping rule
    // Clock Contract §2.7 (DEEP-AUDIT-II §12.3) — the `dd<=31` guard catches month 13 / hour 25 but LEAKS
    // calendar-invalid days: Date.UTC SILENTLY ROLLS Feb 30 → Mar 2, Apr 31 → May 1 onto a WRONG instant.
    // Reject any component out of range, then require the date to ROUND-TRIP (rejects Feb 30 / Apr 31…).
    // `24.00.00` is the ONE legal overflow (§2.7): the next day at 00:00:00. The escape is read BEFORE the
    // range check, because a bare `hh > 23` refused it and the night then carried `t0Ms: null`. Hour 24
    // with any minute or second is still out of range, and the date still has to round-trip.
    var is24 = hh === 24 && mi === 0 && ss === 0;
    if (mo < 1 || mo > 12 || dd < 1 || dd > 31 || (hh > 23 && !is24) || mi > 59 || ss > 59) return null;
    var dateAnchorMs = Date.UTC(year, mo - 1, dd);
    var _dd = new Date(dateAnchorMs);
    if (_dd.getUTCFullYear() !== year || _dd.getUTCMonth() !== mo - 1 || _dd.getUTCDate() !== dd) return null; // date rolled ⇒ invalid
    if (is24) {
      // The recording starts on the NEXT civil day, so the anchor is that day's 00:00 as well.
      var next = dateAnchorMs + 86400000;
      return { t0Ms: next, dateAnchorMs: next, offsetMin: null };
    }
    var t0Ms = Date.UTC(year, mo - 1, dd, hh, mi, ss); // FLOATING — not a real instant
    return { t0Ms: t0Ms, dateAnchorMs: dateAnchorMs, offsetMin: null };
  }

  /* Absolute floating tMs of one sample. recDurMs = record duration in ms.
     ∅ `null + 5000` is 5000: an absent anchor gave a small number that reads as a time in 1970. A
     rate of 0 gave Infinity. Each term has to be a number, and the rate has to be positive. */
  function sampleTMs(t0Ms, recordIndex, recDurMs, sampleIndex, fs) {
    if (![t0Ms, recordIndex, recDurMs, sampleIndex, fs].every(Number.isFinite) || fs <= 0) return null;
    return t0Ms + recordIndex * recDurMs + sampleIndex * (1000 / fs);
  }

  /* ════════════════════════════════════════════════════════════════════════
   EDF+ ANNOTATIONS — TAL parsing  (CPAPDEX-BUILD-BRIEF §1)
   A TAL: +<onset>[\x15<duration>]\x14<text>\x14...\x14\x00
     \x14 = 0x14 (field sep / list end), \x15 = 0x15 (onset|duration sep).
   onset/duration are ASCII floats in SECONDS. The first TAL of each record is
   the timekeeping TAL (text empty) — skip empties.
   ════════════════════════════════════════════════════════════════════════ */
  function parseTAL(bytes) {
    // bytes: Uint8Array of one annotation signal's record. Returns [{onsetSec,durSec,text}]
    var out = [];
    var i = 0,
      n = bytes.length;
    while (i < n) {
      if (bytes[i] === 0x00) {
        i++;
        continue;
      } // padding between TALs
      // onset starts with '+' or '-'
      if (bytes[i] !== 0x2b && bytes[i] !== 0x2d) {
        i++;
        continue;
      }
      var j = i,
        onset = '',
        duration = '',
        text = '',
        dur = false;
      // read onset (and optional duration after 0x15) until 0x14
      while (j < n && bytes[j] !== 0x14) {
        if (bytes[j] === 0x15) {
          dur = true;
          j++;
          continue;
        }
        dur ? (duration += String.fromCharCode(bytes[j])) : (onset += String.fromCharCode(bytes[j]));
        j++;
      }
      j++; // skip the 0x14 that ends onset/duration
      // texts: one or more, each terminated by 0x14; list ends at 0x14 0x00 / 0x00
      while (j < n && bytes[j] !== 0x00) {
        text = '';
        while (j < n && bytes[j] !== 0x14) {
          text += String.fromCharCode(bytes[j]);
          j++;
        }
        j++; // skip 0x14
        var onsetSec = parseFloat(onset);
        /* ∅ AN ABSENT DURATION FIELD IS NOT A ZERO-SECOND EVENT. EDF+ makes the duration optional:
           a TAL carries it only after a 0x15 byte, which `dur` records. `duration ? … : 0` answered 0
           for BOTH an omitted field and a device-written "0", because the string "0" is falsy too. The
           two are different facts. A written 0 is the marker form a real AirSense uses to open or close
           a span, and an omitted field states nothing at all. The reader of an event that carries no
           stated duration must see `null`, so this answers `null` for the omitted field, and keeps a
           written 0 as the 0 the device wrote. A duration that does not parse is also `null`. */
        var durSec = dur ? parseFloat(duration) : null;
        if (durSec != null && !isFinite(durSec)) durSec = null;
        /* ∅ A NON-FINITE ONSET IS NOT A PLACEABLE STAMP (row
           `2026-11-26-cpapdex-tal-onset-guard-admits-a-non-finite-onset`). `!isNaN(onsetSec)` admitted
           Infinity, because `parseFloat('+1e999')` answers Infinity and `isNaN(Infinity)` is false. The
           annotation then reached the stamp below, and it published `tMs = t0Ms + Infinity` as the
           annotation's time. An onset this reader cannot place is the same fact as an onset that does
           not parse, and this guard already dropped that one, so `isFinite` covers both. The sibling
           `durSec` read above has guarded `isFinite` since the duration fix, and `pbOnsetSec` in
           cpapdex-dsp.js states the same reason for the exported span reader. A written 0 is a real
           onset at lights-out and stays. */
        if (text.length && isFinite(onsetSec)) {
          out.push({ onsetSec: onsetSec, durSec: durSec, text: text });
        }
        if (j < n && bytes[j] === 0x00) break; // end of this TAL
      }
      i = j + 1;
    }
    return out;
  }

  /* The onset of the FIRST TAL in an annotation lane's record bytes, which EDF+ makes the record's
     timekeeping TAL: `+<onset>\x14\x14\x00`. Returns seconds, or `null` when the bytes hold no
     signed decimal onset before the first 0x14 or 0x15. Never a guessed onset. */
  function talRecordOnset(bytes) {
    var t = '';
    for (var i = 0; i < bytes.length && i < 64; i++) {
      var b = bytes[i];
      if (b === 0x14 || b === 0x15) break;
      if (b === 0x00) return null;
      t += String.fromCharCode(b);
    }
    if (!/^[+-]\d+(\.\d+)?$/.test(t)) return null;
    var v = parseFloat(t);
    return isFinite(v) ? v : null;
  }

  /* Map vendor annotation text → canonical class (ResMed AirSense EVE/CSL). */
  function classifyAnnotation(text) {
    var s = String(text || '').toLowerCase();
    if (/central\s*ap|^ca\b|\bca$/.test(s)) return 'Central Apnea';
    if (/obstructive\s*ap|^oa\b|\boa$/.test(s)) return 'Obstructive Apnea';
    if (/mixed\s*ap/.test(s)) return 'Mixed Apnea';
    if (/hypop|^h$|\bh\b/.test(s)) return 'Hypopnea';
    if (/rera|effort.?related/.test(s)) return 'RERA';
    /* ResMed AirSense writes its device-scored RERA as the bare text "Arousal". The vendor's own
       daily summary counts these events as its RERA index (STR.edf `RIN`,
       CPAPDEX-STR-SUMMARY-INGEST §RIN), and CPAP Clarity and OSCAR both show them as RERA. Before
       this line the text fell to 'Unclassified' and the device's RERA count was lost (board #13986).
       The match is the WHOLE text only, so a longer label that names an arousal stays unclassified. */
    if (/^\s*arousal\s*$/.test(s)) return 'RERA';
    if (/cheyne|csr|\bcsl\b/.test(s)) return 'Cheyne-Stokes';
    if (/periodic\s*breath|\bpb\b/.test(s)) return 'PeriodicBreathing';
    if (/^apnea$|^apnoea$/.test(s)) return 'Apnea';
    return 'Unclassified';
  }

  /* Vendor annotation text → span EDGE, or null when the text carries no edge word.
     ResMed writes a periodic-breathing span as two zero-duration markers ("CSR Start" / "CSR End")
     rather than one TAL with a duration, and `classifyAnnotation` maps BOTH to 'Cheyne-Stokes' —
     correct as a class, but it erases the only thing that makes the pair a span. Kept separate from
     the class (rather than returned as 'Cheyne-Stokes Start') so no existing class consumer changes
     behaviour. Word-boundary anchored: a text that merely CONTAINS "start" mid-word is not an edge,
     and 'Recording starts' is deliberately matched — it is an edge marker, just not of a PB span,
     and the caller filters by class before it ever looks here. */
  function annotationBoundary(text) {
    var s = String(text || '').toLowerCase();
    if (/\bstarts?\b|\bbegin[s]?\b|\bon\b/.test(s)) return 'start';
    if (/\bends?\b|\bstop[s]?\b|\bfinish(ed)?\b|\boff\b/.test(s)) return 'end';
    return null;
  }

  /* ════════════════════════════════════════════════════════════════════════
   readEDF(arrayBuffer) → decoded record
   {
     edfPlus, startDate, startTime, clock:{t0Ms,dateAnchorMs,offsetMin},
     numRecords, recDurSec, ns, truncated, recordsRead, recordsUnread,
     signals: { <label>: { data:Float32Array, fs, dim, physMin, physMax } },
     annotations: [ { onsetSec, durSec, text, class, tMs } ]
   }
   ════════════════════════════════════════════════════════════════════════ */
  function readEDF(arrayBuffer) {
    var buf = arrayBuffer;
    var total = buf.byteLength;
    if (total < 256) throw new Error('EDF too short: ' + total + ' bytes (need ≥256 header)');

    // ── main header (256 bytes) ──
    var version = asciiTrim(buf, 0, 8);
    var patient = asciiTrim(buf, 8, 80);
    var recording = asciiTrim(buf, 88, 80);
    var startdate = asciiTrim(buf, 168, 8); // dd.mm.yy
    var starttime = asciiTrim(buf, 176, 8); // hh.mm.ss
    var headerBytes = asciiInt(buf, 184, 8);
    var reserved = asciiTrim(buf, 192, 44);
    var numRecords = asciiInt(buf, 236, 8); // may be -1
    var recDurSec = asciiNum(buf, 244, 8);
    var ns = asciiInt(buf, 252, 4);
    var edfPlus = /EDF\+/.test(reserved);
    /* THE LETTER AFTER THE PLUS (Tern batch 190 F1, EF-1). `EDF+C` is continuous: the header stamp
       places every record. `EDF+D` is discontinuous: each record states its own onset in the first
       TAL of its annotation lane, and the time between two records can hold a gap. The test above
       read the plus and not the letter, so both forms took one road. `null` for plain EDF, or for an
       EDF+ header that names neither letter. */
    var continuity = edfPlus ? (/EDF\+D/.test(reserved) ? 'D' : /EDF\+C/.test(reserved) ? 'C' : null) : null;

    if (!ns || ns < 1) throw new Error('EDF: bad signal count ns=' + ns);
    /* THE HEADER SIZE HAS ONE LEGAL VALUE: 256 bytes, and 256 more for each signal. The field was taken
       as written, so a size of 256 gave the text of the signal headers as samples, and a large size gave
       a negative count of records. An absent or zero field takes the legal value. Another value refuses,
       because the file then does not say where its samples start. */
    var headerSpec = 256 + ns * 256;
    if (!headerBytes) headerBytes = headerSpec;
    if (headerBytes !== headerSpec) throw new Error('EDF: the header states ' + headerBytes + ' bytes, and ' + ns + ' signals need ' + headerSpec + ' — the start of the samples is unknown');
    if (total < headerSpec) throw new Error('EDF too short: ' + total + ' bytes (the header of ' + ns + ' signals needs ' + headerSpec + ')');

    // ── per-signal headers (ns × 256 bytes, field-major) ──
    var o = 256;
    var labels = [],
      dims = [],
      physMin = [],
      physMax = [],
      digMin = [],
      digMax = [],
      sampPerRec = [];
    function block(width) {
      var arr = [];
      for (var s = 0; s < ns; s++) arr.push(asciiTrim(buf, o + s * width, width));
      o += ns * width;
      return arr;
    }
    function blockNum(width) {
      var arr = [];
      for (var s = 0; s < ns; s++) arr.push(asciiNum(buf, o + s * width, width));
      o += ns * width;
      return arr;
    }
    function blockInt(width) {
      var arr = [];
      for (var s = 0; s < ns; s++) arr.push(asciiInt(buf, o + s * width, width));
      o += ns * width;
      return arr;
    }
    labels = block(16);
    /* transducer */ o += ns * 80;
    dims = block(8);
    physMin = blockNum(8);
    physMax = blockNum(8);
    digMin = blockInt(8);
    digMax = blockInt(8);
    /* prefilter */ o += ns * 80;
    sampPerRec = blockInt(8);
    /* reserved  */ o += ns * 32;

    /* ── ∅ ABSENCE IS NULL — RECORD GEOMETRY REFUSES, IT DOES NOT DEFAULT ───────────────────
       An EDF is read BY POSITION, so `samples-per-record` is not one signal's property — it is the
       stride of every signal after it. `asciiInt` returns null for a blank or garbage field, and
       absorbing that null as 0 used to corrupt the WHOLE FILE, not just its own signal: the record
       size came out too small, `numRecords` computed from it was too large, and in the decode loop
       the pointer did not advance for that signal, so every later signal in every record read from
       the wrong offset. The result is not missing data — it is a full set of plausible numbers that
       are all wrong, which is the one outcome no consumer can detect.
       Annotation signals are included deliberately: they occupy record bytes like any other.
       This is the refusal the file already makes for `ns` and for a short header, one field later. */
    for (var g = 0; g < ns; g++) {
      if (sampPerRec[g] == null) throw new Error('EDF: unreadable samples-per-record for signal ' + g + ' ("' + (labels[g] || '') + '") — record geometry unknown');
      // A negative count moves the start of every later signal back, so it is no geometry either.
      if (sampPerRec[g] < 0) throw new Error('EDF: negative samples-per-record (' + sampPerRec[g] + ') for signal ' + g + ' ("' + (labels[g] || '') + '") — record geometry unknown');
    }
    /* ⚠ A ZERO record duration is NOT the same absence, and measuring the corpus is what said so.
       `20260612_222819_EVE.edf` writes `0.00` with labels ["EDF Annotations","Crc16"] — ResMed's
       event files carry no periodic sampling, and EDF+ allows a 0 duration for them. A blanket
       `!(recDurSec > 0)` refusal rejected two REAL nights, which is the defect this section exists
       to prevent, one level up: a rule that convicts working behaviour. So the cases split the way
       ∅ splits them — a field that could not be READ is absent; one that was read and says zero is
       a measurement:
         null ⇒ refuse (geometry unknown)
         0    ⇒ accept, and every fs is NULL — there is no rate to state. Never 0, which reads as a
                 measured rate, and never spr/0 = Infinity. */
    if (recDurSec == null) throw new Error('EDF: unreadable record duration — every sampling rate and the whole timeline would be a guess');
    if (recDurSec < 0) throw new Error('EDF: negative record duration (' + recDurSec + ') — not a duration');

    // ── derive record geometry ──
    // every entry is a number by the guard above, so nothing is absorbed here
    var samplesPerRecTotal = sampPerRec.reduce(function (a, b) {
      return a + b;
    }, 0);
    var bytesPerRecord = samplesPerRecTotal * 2; // int16
    var dataStart = headerBytes;
    /* ∅ A RECORD OF ZERO BYTES IS NOT A RECORD, AND IT IS THE ONE DIVISOR THIS BLOCK CANNOT TAKE.
       Every signal declaring 0 samples per record makes `bytesPerRecord` 0. A `-1` count then reads
       `Math.floor(payload / 0)` as Infinity, `recordsRead` as Infinity, and the decode loop below
       has no terminator, because a zero-sample signal never advances its pointer: the read does not
       return and no `try` catches it. Measured: the probe hung under `timeout 5` (exit 124) while
       the same bytes with a positive count returned in 0 ms.
       The refusal is narrow on purpose. A 0 record DURATION stays legal, because two real ResMed
       event nights declare it — the paragraph above measures that. A single lane at 0 samples per
       record also stays legal, and publishes `fs: null` below. Only a file whose EVERY lane declares
       0 carries no sample bytes at all, so it has no geometry to read and nothing to decode.
       No file in the 25-file EDF corpus declares it. */
    if (bytesPerRecord === 0) throw new Error('EDF: every signal declares 0 samples per record — the record carries no bytes, so the record count and the decode stride are both unreadable');
    var payloadBytes = total - dataStart;
    // truncated final record (power-loss): clamp to whole records actually present
    var maxWhole = Math.floor(payloadBytes / bytesPerRecord);
    /* ∅ TRUNCATION IS A PROPERTY OF THE BYTES, AND A `-1` HEADER DECLARES NO COUNT TO COMPARE.
       This block used to overwrite `numRecords` from the file size and then compare `maxWhole`
       against that same number, so `truncated` was false BY CONSTRUCTION for every `-1` header and
       the partial-record pill in `cpapdex-render.js` could never draw. The declared count is read
       FIRST, and the `-1` case answers from the bytes instead: a payload that does not divide into
       whole records ends in a partial one, which is the power-loss shape the flag exists to name. */
    var declaredRecords = numRecords == null || numRecords < 0 ? null : numRecords;
    var partialTail = payloadBytes % bytesPerRecord !== 0;
    var truncated = declaredRecords == null ? partialTail : maxWhole < declaredRecords;
    if (declaredRecords == null) numRecords = maxWhole; // -1 ⇒ compute from file size
    var recordsRead = Math.min(numRecords, maxWhole);
    /* What the FILE says about its own end. The header count is the word of the device, so a file with that
       count of records, and no byte more, is whole. More data than the count means that the header is old. */
    var ending = truncated
      ? { state: 'interrupted', reason: 'file-cut-short', basis: declaredRecords == null ? 'file-size' : 'device-header' }
      : declaredRecords > 0 && maxWhole === declaredRecords && !partialTail
        ? { state: 'complete', reason: null, basis: 'device-header' }
        : { state: 'unknown', reason: null, basis: null };
    /* A declared count BELOW the records present: the reader takes the declared count, and the rest of
       the file is not read. `truncated` says that the file is too short, so it stays false here. This is
       the number of whole records that are present and were not read. */
    var recordsUnread = maxWhole - recordsRead;

    // ── identify annotation signals (EDF+) ──
    var annIdx = {};
    for (var s = 0; s < ns; s++) if (labels[s] === 'EDF Annotations') annIdx[s] = true;

    // ── allocate per-signal output buffers ──
    /* A LABEL IS NOT A KEY UNTIL IT IS UNIQUE. EDF does not forbid two signals with one label, and
       `signals[labels[s]]` gave both of them ONE buffer: the decode loop below then wrote the two
       signals into it alternately, record by record, and the typed array dropped the overflow. The
       first signal keeps its label; a later one gets `<label> #2`, so every lookup by label reads
       one unmixed channel and no channel is lost (Muse hunt U-11). */
    var signals = {};
    var sigKey = [],
      duplicateLabels = [];
    for (var s2 = 0; s2 < ns; s2++) {
      if (annIdx[s2]) continue;
      var key = labels[s2];
      if (Object.hasOwn(signals, key)) {
        duplicateLabels.push(key);
        for (var dup = 2; Object.hasOwn(signals, key); dup++) key = labels[s2] + ' #' + dup;
      }
      sigKey[s2] = key;
      var spr = sampPerRec[s2];
      // the digital range is the DENOMINATOR of the physical scale. A blank or degenerate
      // calibration header used to fall back on `|| 1`, which silently rescales the signal by a
      // factor of (digMax-digMin) — and `NaN || 1` is 1, so an ABSENT range took that path too.
      // An uncalibrated signal cannot be converted to physical units, so it is null, not rescaled.
      /* ∅ A PHYSICAL RANGE OF ZERO WIDTH CALIBRATES NOTHING. `_cal` tested the DIGITAL range only,
         so a header writing `physMin == physMax` gave `_scale: 0` with `calibrated: true`, and every
         sample decoded to `physMin`: a flat lane that published full usage hours and a constant
         median pressure under no refusal. A zero physical width is the same absence as a zero
         digital one, so it takes the same uncalibrated arm. No file in the 25-file EDF corpus
         declares it. Tern batch 118 L3. */
      var _dr = digMax[s2] - digMin[s2];
      var _cal = digMin[s2] != null && digMax[s2] != null && physMin[s2] != null && physMax[s2] != null && _dr !== 0 && physMax[s2] !== physMin[s2];
      var _sMin = _cal ? (-32768 - digMin[s2]) * ((physMax[s2] - physMin[s2]) / _dr) + physMin[s2] : null;
      var _sMax = _cal ? (32767 - digMin[s2]) * ((physMax[s2] - physMin[s2]) / _dr) + physMin[s2] : null;
      /* A range can hold two finite numbers and still give samples that are not finite: `1e39` is past the
         Float32 that holds a sample. Such a range calibrates nothing. */
      if (_cal && !(isFinite(Math.fround(_sMin)) && isFinite(Math.fround(_sMax)))) {
        _cal = false;
        _sMin = _sMax = null;
      }
      signals[key] = {
        data: new Float32Array(spr * recordsRead),
        /* ∅ 0 SAMPLES PER RECORD IS NO RATE, THE WAY A 0 DURATION IS NO RATE. The expression read
           `spr / recDurSec`, which answers a measured 0 Hz for a lane declaring no samples — the
           very reading the duration comment two screens up forbids. Both absences now answer null. */
        fs: recDurSec > 0 && spr > 0 ? spr / recDurSec : null, // 0 ⇒ no periodic sampling: absent, not zero
        calibrated: _cal,
        _scale: _cal ? (physMax[s2] - physMin[s2]) / _dr : null,
        dim: dims[s2],
        physMin: physMin[s2],
        physMax: physMax[s2],
        /* THE ENDS OF THE STORED SAMPLE, in physical units. An EDF sample is an int16, so no sample can
           lie past these two values. The declared range can be narrower than the samples: some writers
           give it as a scale. `null` when the channel has no calibration. */
        storedMin: _sMin,
        storedMax: _sMax,
        _spr: spr,
        _w: 0
      };
    }

    // ── decode records ──
    var dv = new DataView(buf);
    var annotations = [];
    var clock = parseEdfClock(startdate, starttime);

    /* ∅ THE RECORD ONSETS OF AN EDF+D FILE, one per record read, in seconds after the header stamp.
       `parseTAL` drops the timekeeping TAL because its text is empty, so this reads its onset here,
       from the first annotation lane of each record. A record whose onset does not parse holds
       `null`, never its index times the record duration. `null` for every other form. */
    var recordOnsets = continuity === 'D' ? [] : null;
    /* THE ONSET OF THE FIRST RECORD, for each EDF+ form. The header stamp holds whole seconds, so this is
       where a file states the fraction of its start. `null` when no onset is there to read. */
    var startOnsetSec = null,
      startLaneRead = false;

    for (var r = 0; r < recordsRead; r++) {
      var p = dataStart + r * bytesPerRecord;
      for (var sg = 0; sg < ns; sg++) {
        var spr2 = sampPerRec[sg]; // non-null by the geometry guard above
        if (annIdx[sg]) {
          var annBytes = new Uint8Array(buf, p, spr2 * 2);
          if (recordOnsets && recordOnsets.length === r) recordOnsets.push(talRecordOnset(annBytes));
          if (edfPlus && r === 0 && !startLaneRead) {
            startLaneRead = true;
            startOnsetSec = talRecordOnset(annBytes);
          }
          var tals = parseTAL(annBytes);
          for (var k = 0; k < tals.length; k++) {
            var cls = classifyAnnotation(tals[k].text);
            annotations.push({
              onsetSec: tals[k].onsetSec,
              durSec: tals[k].durSec,
              text: tals[k].text,
              class: cls,
              // MULTINIGHT-CORPUS-FINDINGS §1 — a span the vendor encodes as a MARKER PAIR
              // ("CSR Start" … "CSR End", durSec 0 on both) classifies to ONE class, so the class
              // alone cannot tell an opening edge from a closing one and the span collapses to zero
              // length. `boundary` is an ADDITIVE field (class is unchanged, every existing reader
              // keeps working) that preserves the edge so a consumer can pair them.
              boundary: annotationBoundary(tals[k].text),
              tMs: clock ? clock.t0Ms + tals[k].onsetSec * 1000 : null
            });
          }
          p += spr2 * 2;
          continue;
        }
        // numeric signal — int16 LE → physical scaling
        var sig = signals[sigKey[sg]];
        var dMin = digMin[sg],
          pMin = physMin[sg],
          scale = sig._scale;
        for (var i2 = 0; i2 < spr2; i2++) {
          var dig = dv.getInt16(p, true);
          p += 2;
          // an uncalibrated signal yields NaN, never a number scaled by a fabricated denominator
          sig.data[sig._w++] = scale === null ? NaN : (dig - dMin) * scale + pMin;
        }
      }
      if (recordOnsets && recordOnsets.length === r) recordOnsets.push(null); // no annotation lane: no onset
    }

    // drop the timekeeping-only empty annotations already handled (text-empty skipped in parseTAL)
    return {
      version: version,
      edfPlus: edfPlus,
      patient: patient,
      recording: recording,
      startDate: startdate,
      startTime: starttime,
      clock: clock,
      numRecords: numRecords,
      recordsRead: recordsRead,
      recordsUnread: recordsUnread,
      truncated: truncated,
      /* A payload that ends inside a record: the loss sits at the END of the file. When the payload
         divides into whole records and still falls short of the declared count, the bytes do not say
         where the absent records were (Tern batch 190 F1). */
      partialTail: partialTail,
      ending: ending,
      continuity: continuity,
      recordOnsets: recordOnsets,
      startOnsetSec: startOnsetSec,
      recDurSec: recDurSec,
      ns: ns,
      signals: signals,
      duplicateLabels: duplicateLabels,
      annotations: annotations
    };
  }

  /* ════════════════════════════════════════════════════════════════════════
   SELF-TEST — builds a synthetic EDF in memory, round-trips it, asserts:
     • clock: floating t0Ms is viewer-timezone-independent (getUTC* readback)
     • sample scaling exact · sample count = spr×records
     • numRecords = -1 recovered from file size
     • truncated final record tolerated (no throw, recordsRead clamped)
     • EDF+ TAL annotation decoded + classified + absolute tMs reconstructed
   ════════════════════════════════════════════════════════════════════════ */
  function _buildSyntheticEDF(opts) {
    opts = opts || {};
    var ns = 2; // 1 numeric (Press) + 1 annotation
    var recDur = 1,
      records = opts.records || 5;
    var spr = 10; // 10 Hz numeric
    var annSpr = 16; // bytes/2 for annotation channel
    var headerBytes = 256 + ns * 256;
    var bytesPerRecord = (spr + annSpr) * 2;
    var totalRecords = records;
    var size = headerBytes + bytesPerRecord * totalRecords; // FULL size; truncate by slicing at the end
    var buf = new ArrayBuffer(size);
    var u8 = new Uint8Array(buf),
      dv = new DataView(buf);
    function put(str, start, len) {
      var s = String(str);
      for (var i = 0; i < len; i++) u8[start + i] = i < s.length ? s.charCodeAt(i) : 0x20;
    }

    put('0', 0, 8);
    put('X X X X', 8, 80);
    put('Startdate', 88, 80);
    put('13.06.26', 168, 8);
    put('23.14.33', 176, 8);
    put(String(headerBytes), 184, 8);
    put('EDF+C', 192, 44);
    put(opts.numRecordsField != null ? String(opts.numRecordsField) : String(totalRecords), 236, 8);
    put(String(recDur), 244, 8);
    put(String(ns), 252, 4);

    // signal headers (field-major)
    var o = 256;
    put('Press.40ms', o, 16);
    put('EDF Annotations', o + 16, 16);
    o += ns * 16; // labels
    o += ns * 80; // transducer
    put('cmH2O', o, 8);
    put('', o + 8, 8);
    o += ns * 8; // dims
    put('0', o, 8);
    put('-1', o + 8, 8);
    o += ns * 8; // physMin
    put('25.5', o, 8);
    put('1', o + 8, 8);
    o += ns * 8; // physMax
    put('0', o, 8);
    put('-32768', o + 8, 8);
    o += ns * 8; // digMin
    put('255', o, 8);
    put('32767', o + 8, 8);
    o += ns * 8; // digMax
    o += ns * 80; // prefilter
    put(String(spr), o, 8);
    put(String(annSpr), o + 8, 8);
    o += ns * 8; // samp/rec
    o += ns * 32; // reserved

    // data: Press digital 0..255 → phys 0..25.5 (scale 0.1); annotation TAL at rec 2
    var p = headerBytes;
    for (var r = 0; r < totalRecords; r++) {
      for (var i = 0; i < spr; i++) {
        dv.setInt16(p, (r * spr + i) % 256, true);
        p += 2;
      }
      // annotation channel: timekeeping TAL "+<rec>\x14\x14\x00", plus a real event on rec 2
      var ab = new Uint8Array(buf, p, annSpr * 2);
      var w = 0;
      var tk = '+' + r + '\u0014\u0014\u0000';
      for (var c = 0; c < tk.length; c++) ab[w++] = tk.charCodeAt(c);
      if (r === 2) {
        var ev = '+12.5\u00158\u0014Obstructive Apnea\u0014\u0000';
        for (var c2 = 0; c2 < ev.length && w < ab.length; c2++) ab[w++] = ev.charCodeAt(c2);
      }
      /* MULTINIGHT-CORPUS-FINDINGS §1 — the PB encoding a REAL AirSense 11 writes into CSL: a
         zero-duration marker PAIR, not one TAL carrying a duration. Emitted as BYTES (rather than
         as hand-built annotation objects) so the coverage runs the whole path — TAL parse →
         classifyAnnotation → annotationBoundary — instead of only the pairing arithmetic. */
      if (opts.csrMarkers && (r === 1 || r === 3)) {
        var TAL = '\u0014',
          NUL = '\u0000';
        var mk = '+' + (r === 1 ? '10' : '30') + TAL + 'CSR ' + (r === 1 ? 'Start' : 'End') + TAL + NUL;
        for (var c3 = 0; c3 < mk.length && w < ab.length; c3++) ab[w++] = mk.charCodeAt(c3);
      }
      p += annSpr * 2;
    }
    return opts.truncateBytes ? buf.slice(0, size - opts.truncateBytes) : buf;
  }

  function selfTest() {
    var pass = 0,
      fail = 0,
      log = [];
    function ok(name, cond, extra) {
      cond ? pass++ : fail++;
      log.push((cond ? '✓ ' : '✗ ') + name + (extra && !cond ? ' — ' + extra : ''));
    }

    // 1) clock — floating, viewer-tz-independent
    var c = parseEdfClock('13.06.26', '23.14.33');
    ok('clock parses', !!c);
    ok('t0Ms is floating (getUTC* readback == as-written)', c && new Date(c.t0Ms).getUTCHours() === 23 && new Date(c.t0Ms).getUTCFullYear() === 2026 && new Date(c.t0Ms).getUTCDate() === 13);
    ok('offsetMin null (EDF has no zone)', c && c.offsetMin === null);
    ok('year clipping (yy=26 ⇒ 2026)', c && new Date(c.t0Ms).getUTCFullYear() === 2026);
    ok('rejects garbage header', parseEdfClock('99.99.99', 'aa.bb.cc') === null);

    // 2) normal decode
    var rec = readEDF(_buildSyntheticEDF({ records: 5 }));
    ok('signal present', !!rec.signals['Press.40ms']);
    ok('sample count = spr×records', rec.signals['Press.40ms'].data.length === 10 * 5);
    ok('fs = spr/recDur', rec.signals['Press.40ms'].fs === 10);
    ok('scaling exact (dig 10 → 1.0 cmH2O)', Math.abs(rec.signals['Press.40ms'].data[10] - 1.0) < 1e-6);

    // 3) annotation decode + class + absolute tMs
    var ev = rec.annotations.filter(function (a) {
      return a.class !== 'Unclassified';
    });
    ok('EVE annotation decoded', ev.length === 1, 'got ' + ev.length);
    ok('annotation classified', ev[0] && ev[0].class === 'Obstructive Apnea');
    ok('annotation absolute tMs = t0Ms + onset', ev[0] && Math.abs(ev[0].tMs - (rec.clock.t0Ms + 12500)) < 1e-6);

    /* 3b) MULTINIGHT-CORPUS-FINDINGS §1 — the marker-pair span encoding, from BYTES.
       `classifyAnnotation` collapses "CSR Start" and "CSR End" onto ONE class (correct: both are
       Cheyne-Stokes), which is why the class alone cannot delimit a span and every real night
       measured 0 s of periodic breathing. `boundary` is what restores the edges. */
    var recCsr = readEDF(_buildSyntheticEDF({ records: 5, csrMarkers: true }));
    var csr = recCsr.annotations.filter(function (a) {
      return a.class === 'Cheyne-Stokes';
    });
    ok('CSR marker pair decoded from bytes', csr.length === 2, 'got ' + csr.length);
    ok('both markers classify as Cheyne-Stokes (class cannot delimit the span)', csr.length === 2 && csr[0].class === csr[1].class);
    ok('both markers carry durSec 0 (the span has no duration to sum)', csr.length === 2 && !csr[0].durSec && !csr[1].durSec);
    ok('boundary restores the edges the class erases', csr.length === 2 && csr[0].boundary === 'start' && csr[1].boundary === 'end', csr.length === 2 ? csr[0].boundary + '/' + csr[1].boundary : '');
    ok('marker onsets give a 20 s span', csr.length === 2 && csr[1].onsetSec - csr[0].onsetSec === 20, csr.length === 2 ? csr[1].onsetSec - csr[0].onsetSec : '');
    ok('annotationBoundary ignores text with no edge word', annotationBoundary('Central Apnea') === null && annotationBoundary('CSR Start') === 'start' && annotationBoundary('CSR End') === 'end');

    // 4) numRecords = -1 recovered from file size
    var rec2 = readEDF(_buildSyntheticEDF({ records: 5, numRecordsField: -1 }));
    ok('numRecords=-1 recovered', rec2.recordsRead === 5, 'got ' + rec2.recordsRead);

    // 5) truncated final record tolerated
    var rec3 = readEDF(_buildSyntheticEDF({ records: 5, truncateBytes: 12 }));
    ok('truncated record: no throw + flagged', rec3.truncated === true && rec3.recordsRead === 4, 'read ' + rec3.recordsRead);

    return { pass: pass, fail: fail, log: log };
  }

  /* ── exports + CLI ──────────────────────────────────────────────────────── */
  /* ── THE SESSION-GROUPING RULE (CPAP-REAL-CORPUS §F4) — single-sourced here ──────────────────
     Lives in the shared EDF reader because BOTH surfaces that group ResMed files load it, and until
     now each had its OWN rule (EXPORT-PATH-UNREACHABLE-FOLLOWUPS-III):

       adapters/resmed-edf.js : ±60 s of the anchor AND a repeated type opens a NEW set  ← correct
       cpapdex-app.js         : a >15 MINUTE gap opens a new cluster, `files[type] = e`   ← lossy
                                with the comment "last-wins on duplicate type"

     The app's `last-wins` IS silent data loss, and the 15-minute window makes it fire far more often
     than the naive ±60 s cluster the §F4 note was written about. Measured over the real SD card —
     199 night folders, 1008 EDF files — the app rule silently DISCARDS 76 files across 16 nights
     (8.0 %), and the two rules disagree on session count on those same 16. Worst night 2026-04-23:
     the app sees 2 sessions where the rule sees 6, dropping 14 files.

     The `!byType[type]` clause is the load-bearing one: a second EVE/CSL inside the same minute is a
     SEPARATE therapy session, and overwriting it makes its scored apneas vanish with no error.
     Pure: names in, clusters out — no filesystem, no I/O, so it is unit-testable anywhere. */
  /* §2.7 — `Date.UTC` SILENTLY ROLLS an out-of-range component onto a real instant, so every field is
     range-checked before it is used. CPAPDex carries no `clock.js`, so `DexClock` is undefined in
     this bundle and a delegation would throw at evaluation (CLAUDE.md §👥.3): the rules live here a
     second time and `tests/dex-tests.js` pins this copy against its siblings so they cannot drift.
     `parseEdfClock` above keeps its own inline form on purpose — it reads the EDF HEADER clock with
     the vendor's two-digit clipping rule, which is a different contract from a filename stamp.
     The order is load-bearing twice over. A bare `h > 23` guard rejects ISO-8601 `24:00:00`, the one
     legitimate overflow, so the escape sits above the range check; and the round-trip cannot stand in
     for the range check, because minute 99 rolls the HOUR and leaves the date alone. */
  function _mkTMs(Y, M, D, h, mi, se, ms) {
    se = se || 0;
    ms = ms || 0;
    var day0 = Date.UTC(Y, M - 1, D),
      dd = new Date(day0);
    if (dd.getUTCFullYear() !== Y || dd.getUTCMonth() !== M - 1 || dd.getUTCDate() !== D) return null;
    if (h === 24 && mi === 0 && se === 0 && ms === 0) return day0 + 86400000;
    if (h < 0 || h > 23 || mi < 0 || mi > 59 || se < 0 || se > 59 || ms < 0 || ms > 999) return null;
    return Date.UTC(Y, M - 1, D, h, mi, se, ms);
  }
  /* The exported door to `_mkTMs`, which stays the same text as its copies in the other nodes. Each range
     test in there is FALSE for NaN, and `NaN || 0` is 0, so a part that did not parse gave a stamp. An
     OMITTED second or millisecond is still 0. */
  function stampMk(Y, M, D, h, mi, se, ms) {
    if (![Y, M, D, h, mi, se == null ? 0 : se, ms == null ? 0 : ms].every(Number.isFinite)) return null;
    return _mkTMs(Y, M, D, h, mi, se, ms);
  }
  var _F4_RE = /^(\d{8})_(\d{6})_([A-Z0-9]+)\.edf$/i;
  function sessionStampOf(name) {
    var base =
      String(name || '')
        .split('/')
        .pop() || '';
    var m = _F4_RE.exec(base);
    if (!m) return null;
    var d = m[1],
      t = m[2];
    // Clock Contract: components as written → `_mkTMs` (floating wall-clock). Never Date.parse, and
    // never a bare `Date.UTC` — §2.7. `_F4_RE` stays the ACCEPT TEST, so this still claims exactly
    // the names it claimed, and only the instant changes. The old form rolled `20261332_999999` onto
    // 2027-02-05 and `20260230` onto 2026-03-02. `groupSessionSets` clusters within ±60 s of this
    // value, so a fabricated second fuses two therapy sessions or splits one.
    var tMs = _mkTMs(+d.slice(0, 4), +d.slice(4, 6), +d.slice(6, 8), +t.slice(0, 2), +t.slice(2, 4), +t.slice(4, 6), 0);
    if (tMs == null) return null;
    var sec = tMs / 1000;
    return { sec: sec, type: m[3].toUpperCase(), file: name };
  }
  function groupSessionSets(names) {
    var stamps = (names || [])
      .map(sessionStampOf)
      .filter(Boolean)
      .sort(function (a, b) {
        return a.sec - b.sec;
      });
    var clusters = [];
    for (var i = 0; i < stamps.length; i++) {
      var s = stamps[i],
        hit = null,
        hitD = Infinity;
      /* THE NEAREST SET, NOT THE FIRST (EDF-1, board #26739). ResMed opens the EVE/CSL pair some
         seconds before the waveforms. Two pairs inside one minute make two sets, and the first match
         then gave the waveforms of the second session to the first set. The second set kept the scored
         events with no waveform, so the night published an AHI of 0. The strict `<` keeps the EARLIER
         set at an equal distance. */
      for (var j = 0; j < clusters.length; j++) {
        var c = clusters[j],
          d = Math.abs(c.sec - s.sec);
        if (d <= 60 && !c.byType[s.type] && d < hitD) {
          hit = c;
          hitD = d;
        }
      }
      if (hit) hit.byType[s.type] = s;
      else {
        var byType = {};
        byType[s.type] = s;
        clusters.push({ sec: s.sec, byType: byType }); // a repeated type lands HERE — a new set
      }
    }
    return clusters;
  }

  var api = {
    readEDF: readEDF,
    groupSessionSets: groupSessionSets,
    sessionStampOf: sessionStampOf,
    // §2.7 — exposed so `cpapdex-app.js`, which this bundle inlines after this file, validates its
    // own filename stamp through THIS copy instead of opening a second one inside the same bundle.
    stampMk: stampMk,
    parseEdfClock: parseEdfClock,
    sampleTMs: sampleTMs,
    parseTAL: parseTAL,
    classifyAnnotation: classifyAnnotation,
    annotationBoundary: annotationBoundary,
    _buildSyntheticEDF: _buildSyntheticEDF,
    selfTest: selfTest
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.CpapEdf = api;

  if (typeof process !== 'undefined' && process.argv && process.argv.indexOf('--selftest') !== -1) {
    var r = selfTest();
    r.log.forEach(function (l) {
      console.log('  ' + l);
    });
    console.log('\n  EDF reader self-test: ' + r.pass + ' passed, ' + r.fail + ' failed\n');
    if (typeof process.exitCode !== 'undefined') process.exitCode = r.fail ? 1 : 0;
  }
})(typeof window !== 'undefined' ? window : null);
