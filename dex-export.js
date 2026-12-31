/*
 * dex-export.js — Tepna shared export-filename helper (CORE/util)
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0 (the "License"); you may not
 * use this file except in compliance with the License. See the LICENSE and
 * NOTICE files at the project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * ────────────────────────────────────────────────────────────────────────
 * ONE source of truth for every node's export download filename
 * (EXPORT-HYGIENE-2026-06-27-BRIEF §2). Replaces the copy-pasted, drifting,
 * Clock-Contract-VIOLATING `_exportTs()` that every *-app.js carried (each built
 * the stamp from `new Date()` read through LOCAL getters — the export-click
 * wall-clock, viewer-timezone-dependent, naming the wrong night for an overnight
 * recording). This helper instead stamps the RECORDING ANCHOR `t0Ms`, read back
 * via getUTC* (Clock Contract §5), so a name:
 *   · identifies the NIGHT the file is about (not when Export was clicked),
 *   · is DETERMINISTIC (re-exporting the same recording yields the same name),
 *   · is VIEWER-TIMEZONE-INDEPENDENT by construction (getUTC*, never getHours()).
 * A missing t0Ms → the literal `undated`, NEVER a fabricated now() (Clock Contract
 * §1/§6; epistemic-honesty invariant).
 *
 *   exportName({ node, t0Ms, kind, ext, spanDays, contentId })
 *     → "<Node>_<YYYY-MM-DD>_<HHMM>_<kind>.<ext>"             (single recording)
 *     → "<Node>_<YYYY-MM-DD>_<N>d_<kind>.<ext>"               (spanDays = N, e.g. HRVDex window)
 *     → "<Node>_<YYYY-MM-DD>_<HHMM>_<kind>_<contentId>.<ext>" (with recording.contentId)
 *     → "<Node>_undated_<kind>.<ext>"                         (t0Ms null / non-finite)
 *
 *   node     : frozen LEXICON node name (capital-D, acronym stems all-caps), e.g. 'PulseDex'
 *   t0Ms     : recording anchor (floating wall-clock ms) or null
 *   kind     : controlled vocabulary — one of EXPORT_KINDS (see below). This is the
 *              FILENAME kind segment ONLY — entirely separate from the FROZEN in-file
 *              schema.name:"ganglior.node-export" (brief §2.3 frozen-name note).
 *              exportName does NOT check membership: it defaults an absent kind to
 *              'summary' and otherwise writes what it is handed. The vocabulary is held
 *              against the CALL SITES by the suite's node-lane census (dex-tests.js,
 *              group 'the exportName kind vocabulary is closed over its call sites'),
 *              which parses every exportName( site in the tracked root sources and runs
 *              BOTH ways: a kind outside the set reds, and a member no call site passes
 *              reds as dead vocabulary. A runtime
 *              throw was rejected: an export is the one moment a reader has the data in
 *              hand, so a bad kind must red in CI and never on the reader's click.
 *   ext      : format extension — json | csv | jsonl | html (the format lives in the
 *              EXTENSION, never duplicated into the kind segment).
 *   spanDays : for a multi-night export, the count of days from `seriesDays` or `windowDays`; single-
 *              recording nodes pass null/omit. (brief §2.4 span-aware names.)
 *   contentId: OPTIONAL short content digest from EXPORT-IDENTITY's recording.contentId
 *              (identity-free, deterministic). When a non-empty string it is appended AFTER
 *              the kind segment as `_<contentId>` (brief §2.5 / EXPORT-HYGIENE-FOLLOWUPS-II §1).
 *              Omit / empty / non-string → name UNCHANGED, so non-adopting nodes + interop
 *              files are untouched. Sanitized to [a-z0-9] (filename-safe), exactly like ext.
 *
 * Identity-free (brief §2.5 / EXPORT-IDENTITY): the name carries NO patient name and
 * NO device serial. The only sanctioned disambiguator is the short content digest
 * from EXPORT-IDENTITY's recording.contentId, appended optionally as `_<contentId>`
 * (WIRED 2026-06-29, EXPORT-HYGIENE-FOLLOWUPS-II §1, now that PulseDex surfaces
 * recording.contentId — EXPORT-IDENTITY-FOLLOWUPS §1); do not invent a separate id here.
 *
 * DOM-free; sync; loadable in node:vm (no Date-locale, no document, no localStorage).
 * ──────────────────────────────────────────────────────────────────────── */
(function (root) {
  'use strict';

  // Controlled `kind` vocabulary (brief §2.3) — collapses the per-node drift
  // (_summary / _multi<N> / _ganglior / .node-export.json double-suffix) into four.
  //   ganglior  : the ganglior.node-export JSON — the fusion currency
  //   summary   : human-readable metrics table (CSV/JSON)
  //   series    : per-record rows (multi-recording array / JSONL) — NO count suffix
  //   hypnogram : a staged sleep sequence (HypnoExport viewer CSV / JSON)
  // The set is exactly the PRODUCED set, and the suite census holds it there in BOTH
  // directions: no call site may pass a kind outside it, and no member may sit here with
  // no call site. `hypnogram` joined on 2026-11-16, measured over 26 exportName( call
  // sites in 522 tracked sources: ecgdex-app.js and oxydex-app.js had shipped it since
  // HypnoExport arrived, outside a vocabulary enumerated in June 2026 and never consulted
  // by this module. It is not foldable into `series`: ECGDex's cross-recording export at
  // ecgdex-app.js:3177 passes kind 'series' with spanDays null for one recording, so a
  // hypnogram renamed to 'series' collides on the identical filename.
  // `report` (rendered HTML/PDF, brief §2.3) LEFT on 2026-11-17: it was enumerated in
  // June 2026 and no call site ever passed it, so the array published an export shape
  // nobody could produce. Re-measured at a28b9aae2 over 131 root `*.js` files: 26 call
  // sites, 29 site-values, 13 summary, 10 series, 4 ganglior, 2 hypnogram, 0 report, 0
  // unresolvable. The two rendering paths, dex-actions.js:86 and integrator-app.js:448,
  // call window.print() and build no filename at all. Wiring a report export brings the
  // name back beside its call site, in one PR.
  var EXPORT_KINDS = ['ganglior', 'summary', 'series', 'hypnogram'];

  function _p2(n) {
    n = '' + n;
    return n.length < 2 ? '0' + n : n;
  }
  // Clock Contract §5: read the floating t0Ms back via getUTC* ONLY, so the output
  // is identical on any machine regardless of the viewer's timezone.
  function _date(ms) {
    var d = new Date(ms);
    return d.getUTCFullYear() + '-' + _p2(d.getUTCMonth() + 1) + '-' + _p2(d.getUTCDate());
  }
  function _hhmm(ms) {
    var d = new Date(ms);
    return _p2(d.getUTCHours()) + _p2(d.getUTCMinutes());
  } // HHMM, no colon (filename-safe)

  /* THE NUMBER OF DAYS IN A FILE NAME — one rule for the callers. Each one took the time between the
     first and the last start, so seven nights read `6d`.
     `seriesDays` counts the days of a list of start stamps, first and last included. It rounds the time
     between them and does not count calendar dates: a night that starts at 23:50 and one that starts at
     00:10 are neighbours, and their dates can be 0 or 2 apart. All starts in one day give 0, and
     `exportName` then keeps the HHMM stamp, which tells two exports of one day apart. */
  function seriesDays(stamps) {
    var v = (stamps || []).filter(function (t) {
      return typeof t === 'number' && isFinite(t);
    });
    if (v.length < 2) return null;
    var lo = v[0],
      hi = v[0];
    for (var i = 1; i < v.length; i++) {
      if (v[i] < lo) lo = v[i];
      if (v[i] > hi) hi = v[i];
    }
    var gap = Math.round((hi - lo) / 864e5);
    return gap > 0 ? gap + 1 : 0;
  }
  /* `windowDays` counts the days that a window with a start and an END touches: two nights from 22:00 to
     06:00 last 1.33 days and are 2. A window of one day or less keeps its rounded value, 0 or 1. */
  function windowDays(startMs, endMs) {
    if (typeof startMs !== 'number' || typeof endMs !== 'number' || !isFinite(startMs) || !isFinite(endMs)) return null;
    var d = (endMs - startMs) / 864e5;
    return d > 1 ? Math.ceil(d) : Math.max(0, Math.round(d));
  }

  function exportName(opts) {
    opts = opts || {};
    var node = opts.node || 'Dex';
    var kind = opts.kind || 'summary';
    var ext = (opts.ext || 'json').toLowerCase().replace(/[^a-z0-9]/g, '');
    var t0Ms = opts.t0Ms;
    var spanDays = opts.spanDays;
    // OPTIONAL recording.contentId disambiguator (brief §2.5 / EXPORT-HYGIENE-FOLLOWUPS-II §1):
    // sanitize to [a-z0-9] (filename-safe, like ext); empty / non-string → '' → no suffix, name unchanged.
    var cid = typeof opts.contentId === 'string' ? opts.contentId.toLowerCase().replace(/[^a-z0-9]/g, '') : '';

    /* DX-1 (residue 2026-12-02-exportname-reads-an-out-of-range-anchor-and-a-sub-day-span) — a finite
       anchor outside the Date range (|t| > 8.64e15 ms) read as an invalid Date and named the file
       `NaN-NaN-NaN`. Such an anchor places nothing, so it is `undated`.

       DE-1 (Tern batch 208, report 247 F3) — THE DATE RANGE IS NOT THE PLAUSIBLE RANGE. A `t0Ms` of
       0 passed every test above it and named the file `1970-01-01_0000`, so a caller that writes 0
       for "no recording start" got a confident date where §∅ promises an absence. A serial, a row
       id and an epoch in seconds land in the same place. The bound is the plausible floating-epoch
       window: 1e11 is 1973-03-03 and 4e12 is 2096-10-02, the same two numbers `clock.js` reads as
       `CK_EPOCH_MIN_MS` and `CK_EPOCH_MAX_MS` for `_ckNumEpoch` and `_ckAnchorMs`.

       The numbers sit here as literals, and they cannot delegate: `dex-export.js` is inlined into
       every one of the app bundles, and GlucoDex and CPAPDex carry no `clock.js`, so `DexClock` is
       undefined there (CLAUDE.md §3). A delegating alias would throw at module evaluation.

       The window replaces DX-1's `Date` range test, and does not join it: every anchor the `Date`
       range refuses sits outside 1e11 to 4e12 as well, so a second test would never decide a case.
       DX-1's two legs on 9e15 and -9e15 stay green, and its leg on the range edge 8.64e15 now reads
       `undated` — the one assertion this change moves. */
    var DE_EPOCH_MIN_MS = 1e11,
      DE_EPOCH_MAX_MS = 4e12;
    var dated = typeof t0Ms === 'number' && isFinite(t0Ms) && t0Ms >= DE_EPOCH_MIN_MS && t0Ms <= DE_EPOCH_MAX_MS;
    var spanOk = typeof spanDays === 'number' && isFinite(spanDays);
    var stamp;
    if (!dated) {
      stamp = 'undated'; // honesty: never a fabricated now()
    } else if (spanOk && (spanDays >= 1 || (spanDays > 0 && Math.round(spanDays) >= 1))) {
      stamp = _date(t0Ms) + '_' + Math.round(spanDays) + 'd'; // span-aware (brief §2.4)
    } else if (spanOk && spanDays > 0) {
      /* DX-1 — a span under half a day rounded to `0d`. It keeps the window form, written `lt1d`:
         `<` is illegal in a Windows file name, and a browser rewrites it. A span of exactly 0 keeps
         the HHMM stamp (MUT-2026-12-01-dex-export X2). */
      stamp = _date(t0Ms) + '_lt1d';
    } else {
      stamp = _date(t0Ms) + '_' + _hhmm(t0Ms); // single recording
    }
    return node + '_' + stamp + '_' + kind + (cid ? '_' + cid : '') + (ext ? '.' + ext : '');
  }

  // ── SCRUB FOR SHARING (SELF-INGEST §5 · shared helper D1, SELF-INGEST-FOLLOWUPS-2026-07-03) ──
  // De-raw'd ≠ de-identified: a node-export's schema.provenance.inputs[].name can carry a DEVICE
  // SERIAL / source filename + inputs[].sha256. For clinical sharing return a deep CLONE with those
  /* ────────────────────────────────────────────────────────────────────────
     recording.coverage — the WRITER side of the sparse-coverage contract
     (DEEP-AUDIT-III §6.2 built the READER; INTEGRATOR-GAP-AWARE-OVERLAP part 1 wired it to the
     published quantities; this is part 2 — the emitters).

     WHY IT LIVES HERE. `integrator-dsp.js recSegments` is the single reader of this block, and until
     now HRVDex was its single writer — one node, one hand-rolled literal. Three more nodes now owe the
     same block, and three more hand-rolled literals is how a shape drifts. The DERIVATION is
     irreducibly node-local (ECGDex reads dropouts off its `gaps[]`, PpgDex off `relSec` jumps, OxyDex
     off row stamps); the ASSEMBLY is not, so the assembly is single-sourced here — same reasoning that
     put `parseTimestamp` in `clock.js`.

     WHY IT RETURNS null FOR A CONTIGUOUS RECORDING. A node that omits `coverage` makes no coverage
     claim, and the Integrator falls back to the envelope — which, for a recording with no holes, IS
     the coverage. Emitting `kind:"continuous"` on every clean export would therefore add no
     information while moving every committed fixture's bytes. So: a node declares coverage exactly
     when it has something to declare, i.e. when it found a hole. `segments.length <= 1` ⇒ null.

     `spanSec` is the ENVELOPE (first start → last end) and `recordedSec` is the COVERAGE (the sum of
     the segments). They are different fields with different names so neither can be read as the other
     — the same discipline §6.2 established for HRVDex.

     segs: [[startMs, endMs], …] or [{ startMs, endMs }, …] or [{ startMs, durSec }, …], floating
     wall-clock ms. The last form is this function's own output, so a caller can feed a block back in.
     Unsorted / overlapping / zero-length input is tolerated: it is sorted, merged and filtered here,
     because a caller deriving segments from a noisy stream should not also have to own interval algebra.

     AN OPEN SEGMENT IS A POINT, NEVER A GUESSED END (DW-1, Tern batch 122 A2). A segment with a start
     and no end (`endMs` and `durSec` both absent or not finite) was recorded for an unknown length.
     It used to be dropped with no count, so an open tail at 9 h published `spanSec` for 6 h. It is now
     published as `{ startMs, durSec: null }`, the shape HRVDex writes and the shape the Integrator's
     `recSegments` already reads as a point. `n` counts every published segment and `nWithDuration`
     counts the closed ones, so `n - nWithDuration` is the count of open segments. `spanSec` reaches the
     latest start or end. `recordedSec` sums the closed segments only, and is null when none is closed.
     An open segment that starts inside a closed one opens no hole, so the closed one absorbs it.
     Numbers are tested with `typeof`, never the global `isFinite`, which admits `'1234'` (§∅). */
  function coverageFromSegments(segs, opts) {
    if (!Array.isArray(segs) || !segs.length) return null;
    opts = opts || {};
    var _num = function (v) {
      return typeof v === 'number' && isFinite(v);
    };
    var clean = [],
      open = [];
    /* A segment this writer cannot place is counted in `nRefused`. Skipped in silence, one usable part
       beside one unusable part read null, and a reader takes null as a contiguous record. */
    var nRefused = 0;
    for (var i = 0; i < segs.length; i++) {
      var s = segs[i];
      if (!s) {
        nRefused++;
        continue;
      }
      var a, b;
      if (Array.isArray(s)) {
        a = s[0];
        b = s[1];
      } else {
        a = s.startMs;
        b = _num(s.endMs) ? s.endMs : _num(s.durSec) && _num(a) ? a + s.durSec * 1000 : null;
      }
      // A segment with no start is not a segment.
      if (!_num(a)) {
        nRefused++;
        continue;
      }
      // No end at all: the length is unknown. Keep the start as a point (see above).
      if (!_num(b)) {
        open.push(a);
        continue;
      }
      // A zero/negative-length CLOSED segment is a point the caller measured as empty. It cannot
      // create overlap, and dropping it matches recSegments' own treatment of a zero length.
      if (!(b > a)) {
        nRefused++;
        continue;
      }
      clean.push([a, b]);
    }
    clean.sort(function (x, y) {
      return x[0] - y[0];
    });
    var merged = clean.length ? [clean[0].slice()] : [];
    for (var j = 1; j < clean.length; j++) {
      var last = merged[merged.length - 1];
      if (clean[j][0] <= last[1]) last[1] = Math.max(last[1], clean[j][1]);
      else merged.push(clean[j].slice());
    }
    // An open start inside a closed segment opens no hole. Repeated open starts are one point.
    var points = [];
    open.sort(function (x, y) {
      return x - y;
    });
    for (var o = 0; o < open.length; o++) {
      var inside = false;
      for (var m = 0; m < merged.length; m++) {
        if (open[o] >= merged[m][0] && open[o] <= merged[m][1]) {
          inside = true;
          break;
        }
      }
      if (!inside && points[points.length - 1] !== open[o]) points.push(open[o]);
    }
    // No hole to declare ⇒ no claim to make (see above). One closed segment alone is contiguous.
    // A refused segment is a hole this writer knows of, so the claim stands on fewer than two parts.
    if (merged.length + points.length < 2 && !nRefused) return null;
    if (!merged.length && !points.length) {
      return {
        kind: 'sparse',
        spanSec: null,
        segments: [],
        recordedSec: null,
        nWithDuration: 0,
        n: 0,
        nRefused: nRefused,
        source: opts.source != null ? opts.source : null
      };
    }
    /** @type {Array<{ startMs: number, durSec: (number|null), _end: number }>} */
    var out = [];
    for (var q = 0; q < merged.length; q++) {
      out.push({ startMs: merged[q][0], durSec: +((merged[q][1] - merged[q][0]) / 1000).toFixed(3), _end: merged[q][1] });
    }
    for (var w = 0; w < points.length; w++) out.push({ startMs: points[w], durSec: null, _end: points[w] });
    out.sort(function (x, y) {
      return x.startMs - y.startMs;
    });
    var firstMs = out[0].startMs,
      lastMs = -Infinity,
      recordedMs = 0;
    for (var k = 0; k < out.length; k++) {
      if (out[k]._end > lastMs) lastMs = out[k]._end;
    }
    for (var r = 0; r < merged.length; r++) recordedMs += merged[r][1] - merged[r][0];
    /* DX-1 (residue 2026-12-02-coverage-from-segments-rounds-a-hole-to-zero-seconds) — this block
       exists only because a hole exists, and whole-second rounding could still publish
       `spanSec == recordedSec`: two 1.4 s segments 100 ms apart read 3 s over 3 s. A measured hole
       under 1 s rounds UP to 1 s, so the published span always exceeds the recorded time. */
    var spanSec = Math.round((lastMs - firstMs) / 1000),
      recordedSec = merged.length ? Math.round(recordedMs / 1000) : null;
    if (recordedSec != null && lastMs - firstMs > recordedMs && spanSec <= recordedSec) spanSec = recordedSec + 1;
    var block = {
      kind: 'sparse',
      spanSec: spanSec,
      segments: out.map(function (sg) {
        return { startMs: sg.startMs, durSec: sg.durSec };
      }),
      recordedSec: recordedSec,
      // `n - nWithDuration` counts the open segments. Both fields keep the block shape-identical
      // to HRVDex's.
      nWithDuration: merged.length,
      n: out.length,
      // What OPENED the holes, for a reader deciding whether to trust them. Free-form, node-supplied.
      source: opts.source != null ? opts.source : null
    };
    // Additive: present only when a segment was refused.
    if (nRefused) block.nRefused = nRefused;
    return block;
  }

  // stripped while KEEPING: the full clinical summary (nights[]/recordings[]/… + ganglior_events[] +
  // crossNight), a COARSE build stamp (buildHash + generated, so provenance integrity survives), and
  // recording.contentId (the identity-free EXPORT-IDENTITY handle). PURE: never mutates the input.
  // ONE implementation for every node (D1) — OxyDex shipped its own oxyScrubExport in the pilot; it
  // folds into this on OxyDex's next re-bundle (leaving it now avoids an export-inert OxyDex churn).
  // The OxyDex and CPAPDex call sites default ON since 2026-11-09, so the file a user shares carries no
  // serial. DOM-free; node:vm-safe.
  /* THE SCRUB IS ALLOW-LIST DRIVEN (EXPORT-SCRUB-ALLOWLIST §3, owner ruling 2026-10-12). The key
     sets live in `export-schema.js`, which nine bundles carry; this function owns the MECHANISM and
     holds no key knowledge of its own. What the deny-list before it looked like, and why it had to
     go: `_SCRUB_FILE_KEYS` + `_FILE_SHAPE_RE` + three per-block delete passes, every entry of which
     was added AFTER a leak. A filename is an identifier (an O2Ring export embeds the device serial
     and can embed a personal name) and it reached the envelope by four routes — `nights[].file`,
     `sessions[].source`, the per-element `provenance` copy, and that copy's `schema.provenance`
     twin. Each route cost its own measurement: with the 07-xx scrub ON, a real export still named
     `Jane_Smith_O2Ring S 2100_20260612230016.csv`. Under an allow-list a fifth route needs no fifth
     fix, because a key nobody declared never reaches the output.
     SELF-INGEST §5 acceptance: a scrubbed JSON contains no device serial, filename or input sha256. */
  function _uniqSorted(list) {
    /* A5 (Tern batch 59) — a prototype-free set. On a plain `{}` the inherited `constructor`,
       `toString` and `__proto__` read as already seen, so a dropped key of that name vanished from
       the report. */
    var seen = Object.create(null);
    var out = [];
    for (var i = 0; i < list.length; i++) {
      if (seen[list[i]]) continue;
      seen[list[i]] = true;
      out.push(list[i]);
    }
    return out.sort();
  }
  /* A surviving provenance block carries the mark, at every depth it survives at — the element copy
     and its schema twin included, which is where the old scrub's two passes drifted apart. */
  function _markProv(block) {
    if (block && typeof block === 'object' && block.provenance && typeof block.provenance === 'object') {
      block.provenance.scrubbed = true;
    }
  }
  /* REFUSES when the allow-list is absent, and this is deliberate. The alternatives are both worse:
     a silent pass-through emits the caller's identifiers under a `scrubbed: true` mark, and a
     fallback deny-list is the fail-open code this replaced, kept alive in the one state nobody
     tests. A privacy boundary that cannot read its own declaration has nothing honest to return.
     CLAUDE.md §👥.3 is the precedent — an unguarded delegate throws, and guarding it converts the
     crash into silent disablement. Load `export-schema.js` before this file (every bundle that
     carries `dex-export.js` does; `dex-coload.js shared:` and the vm loaders in tools/ list both). */
  /* The drop list that an earlier scrub wrote. A file can hold anything under that name, so
     `ExportSchema.dropPath` reads each entry. */
  function _priorDrops(S, schema) {
    var list = schema && schema.scrubbed === true ? schema.scrubDropped : null;
    return Array.isArray(list) ? list.map(S.dropPath) : [];
  }
  /* Takes the allow-list as an ARGUMENT so the refusal below is reachable from a test without
     deleting a global out from under a live realm. `scrubExport` is the one-line production path. */
  /* SPN-1B · report 356 A1 — THE TYPE GATE EXAMINES WHAT AN ANNOTATION NAMES. `dex-contracts.js`
     declares the frozen seam, and `tsc --checkJs` compared it against nothing, because no annotated
     site named the typedefs. This function HANDLES a real node-export, so naming the type here makes
     the gate read the declaration against the code that touches it. */
  /**
   * @param {*} S the shared allow-list from `export-schema.js`, taken as an argument so a test reaches the refusal
   * @param {GangliorNodeExport} envelope a node-export on the frozen cross-node seam
   * @returns {GangliorNodeExport} the projected copy, marked scrubbed
   */
  function _scrubWith(S, envelope) {
    if (!envelope || typeof envelope !== 'object') return envelope;
    /* AN ARRAY IS THE ONE SHAPE THAT SURVIVES THE GUARD ABOVE AND CARRIES NO MARK OUT.
       `typeof [] === 'object'`, so an array-shaped envelope reached `project`, which returns an array
       verbatim (`export-schema.js`, the `Array.isArray` arm). `out` was then the clone itself: every
       identifier unprojected, `scrubDropped` empty, and `out.schema = {}` written to a NON-INDEX
       property that `JSON.stringify` drops. So the written file kept the raw upload filename, the
       input sha256 and any serial that filename carries, and it carried no scrub mark at all, while an
       app reading `schema.scrubbed` in memory still printed the shared-for-sharing note beside it.
       Row 2026-11-09-the-scrub-marks-an-array-shaped-export-and-projects-nothing.
       The refusal is the same stance as the one below, for the same reason: a privacy boundary that
       cannot project what it was handed has nothing honest to return, and a silent pass-through is
       worse than a throw. No caller passes an array — the seven node modules each hand one envelope
       object to `scrubExport` — so this closes a hole rather than a path. */
    if (Array.isArray(envelope)) {
      throw new Error(
        'dex-export: scrubExport cannot project an array-shaped envelope — refusing to mark it scrubbed, because the allow-list projects nothing over an array and the mark does not survive serialization'
      );
    }
    if (!S || typeof S.project !== 'function' || typeof S.dropPath !== 'function') {
      throw new Error('dex-export: scrubExport needs the shared allow-list from export-schema.js — refusing to mark an export scrubbed without it');
    }
    var dropped = [];
    /* Deep clone first: `project` copies a declared metric bag by reference, and the output must not
       alias the caller's data any more than it must not mutate it. */
    /** @type {GangliorNodeExport} */
    var out = S.project('envelope', JSON.parse(JSON.stringify(envelope)), '', dropped);
    if (!out.schema || typeof out.schema !== 'object') out.schema = /** @type {GangliorExportSchema} */ ({});
    /** @type {GangliorExportSchema} */
    var sc = out.schema;
    sc.scrubbed = true;
    /* §∅ — the absence is REPORTED, never silent. Every key the allow-list removed is named here as
       a dotted block path, so a node author who adds a field reads it off the export instead of
       discovering months later that fusion never received it. */
    /* A second scrub finds nothing more to drop, and an empty list then said that nothing was ever
       dropped. So the paths of the first scrub stay. `dropPath` keeps the shape of a path only. */
    sc.scrubDropped = _uniqSorted(_priorDrops(S, envelope.schema).concat(dropped));
    _markProv(sc);
    for (var a = 0; a < S.ELEMENT_ARRAYS.length; a++) {
      var arr = out[S.ELEMENT_ARRAYS[a]];
      if (!Array.isArray(arr)) continue;
      for (var i = 0; i < arr.length; i++) {
        if (!arr[i] || typeof arr[i] !== 'object') continue;
        _markProv(arr[i]);
        _markProv(arr[i].schema);
      }
    }
    return out;
  }
  /**
   * @param {GangliorNodeExport} envelope
   * @returns {GangliorNodeExport}
   */
  function scrubExport(envelope) {
    return _scrubWith(root.ExportSchema, envelope);
  }

  /* ── THE SHARED TIMING BLOCK — `recording.timing` on every node-export ──────────────────────────
     (DEVICE-TIME-HANDLING-2026-10-29-BRIEF U5.)

     Each node reshaped the host-axis verdict BY HAND, field by field, and the two that do it most
     (`ecgdex-dsp.js`, `ppgdex-dsp.js`) carry comments recording what that cost: `stability` computed
     in `clock.js` and dropped one layer down, `independent`/`spreadMs` discarded a line after they
     were computed, `tau0`/`noiseType` read back off names the spine never wrote. A reshape drops
     whatever it does not name. Five nodes named nothing at all — OxyDex, PulseDex, HRVDex, GlucoDex
     and CPAPDex publish no timing provenance, so a consumer cannot tell "one clock" from "nobody
     looked", and those are different facts.

     This is the ONE builder. Fifteen keys, always all fifteen, in this order, whatever the node:

       timingSource  'device+host' | 'host' | 'device' | 'device-only' | 'none'
       independent   true | false | null  — Clock Contract §7: was the host column a SECOND clock?
       anchors       int | null           — host↔device anchor pairs the axis was built from
       spanMs        number | null        — the span the `ppm` below was measured over
       ppm           number | null        — the smoothed divergence rate
       spanPpm       number | null        — the same ratio BEFORE the running median
       ppmEstimator  'end-to-end-median' | 'single-window' | null  — which arm produced the `ppm`
       ppmUncertainty number | null       — sigma-y at this span in ppm, the CONSERVATIVE bound that sizes the `ppm`
       resyncs       int | null           — device-clock resync steps detected
       seams         int | null           — discontinuities in the PUBLISHED axis
       rate          number | null        — the sample rate the node SPENDS, after any correction
       rateRaw       number | null        — the rate it parsed, before the correction
       rateApplied   true | false | null  — did the correction reach the published `rate`?
       fsSource      string | null        — the label the node gives its rate source, never a measurement
       reason        string | null        — why a key above is null, or why the source is negative

     WHY IT LIVES HERE AND NOT IN `clock.js`. The unit was written against `clock.js`, which sits in 5
     of 8 app bundles, and therefore planned a node-local twin for PpgDex, GlucoDex and CPAPDex —
     three hand-written copies of the shape this function exists to stop being hand-written.
     `dex-export.js` is carried by 9 of 9 bundles, so the same code reaches every node with no twin.
     This block CONSUMES a `DexClock.hostAxis` result and never produces one, so it needs the spine
     present no more than `coverageFromSegments` above does.

     ∅ ABSENCE IS NULL. A node with no host stamp column writes `timingSource:'device-only'` and
     `independent:false` — a measured fact about its input format, not silence — while every number it
     could not measure stays `null` beside a sentence naming WHY. A node that does not look for
     resyncs writes `null`, never `0`: nobody looked is not none found.

     `'device-only'` IS NOT `'device'`. `'device'` means a host column was there and carried nothing
     the device column did not already have (`independent:false` — the whole phone-captured tree).
     `'device-only'` means there was no host column to read at all. A consumer sizing a capture path,
     or picking clock legs for a three-cornered hat, has to tell those two apart.

     A node that already owns a provenance lattice (ECGDex, PpgDex) passes its own `timingSource` and
     this function VALIDATES rather than re-derives it, so no committed export changes meaning. The
     derivation below serves the nodes that had none. It routes an UNMEASURED `drawn` verdict to
     `'host'`, never to `'device+host'`: the top tier claims a real second clock disciplined the
     recording, and "we never measured whether the device column is a clock" may not reach it.
     Under-claiming is the honest failure (PpgDex's arm at `ppgdex-dsp.js:1709`, verbatim).

     `seams` BESIDE `resyncs`, THOUGH TODAY THEY AGREE. Every node that detects a seam detects it AS a
     counter step (`ppgdex-dsp.js:5343` defines `clockSeam` as `!!clockResyncs.length`), so a node that
     declares no seams of its own gets the resync count here. The key is still its own, because a seam
     is a fact about the PUBLISHED axis — a node can refuse over a data gap that no counter step marks
     — and a consumer must not have to know which node is which to read it. */
  /** @type {Array<"device+host"|"host"|"device"|"device-only"|"none">} */
  var TIMING_SOURCES = ['device+host', 'host', 'device', 'device-only', 'none'];
  /* THE TWO ARMS `clock.js` CAN PRODUCE A `ppm` WITH, closed exactly as the vocabulary above is.
     `'end-to-end-median'` reads `(sm[n-1] - sm[0]) / span` and divides the running median's end clamp
     out; `'single-window'` reads `sm[n-1] / span`, which runs where the width-21 median covers the
     whole series and still under-reads by `1 - 5/(n-1)` (CLAUDE.md §7, `docs/CLAUDE-MD-RATIONALE.md`).
     The two do not carry the same bias, so a reader who cannot tell which arm answered cannot apply
     either statement. An unknown string is therefore an absence here, never a value passed through. */
  /** @type {Array<"end-to-end-median"|"single-window">} */
  var PPM_ESTIMATORS = ['end-to-end-median', 'single-window'];

  function _tbNum(v) {
    return typeof v === 'number' && isFinite(v) ? v : null;
  }
  // A count, or `null`. Never a `0` standing in for an absent measurement: an empty ARRAY is a node
  // that looked and found none, `null`/`undefined` is a node that did not look, and the two differ.
  function _tbCount(v) {
    if (v == null) return null;
    if (Array.isArray(v)) return v.length;
    if (typeof v === 'boolean') return null; // a boolean is a verdict, not a count — do not coerce it
    return typeof v === 'number' && isFinite(v) && v >= 0 ? Math.round(v) : null;
  }

  /* A RATE, or `null`. Finite and above zero: a sampling rate of `0` is not a slow recording, it is
     an absent measurement, and §∅ forbids one standing in for the other. The ceiling is deliberate
     at nothing — a node that parses an implausible rate publishes it, because silently nulling a
     wrong number hides the parse bug the field exists to expose. */
  function _tbRate(v) {
    return typeof v === 'number' && isFinite(v) && v > 0 ? v : null;
  }

  // AN ESTIMATOR ARM, or `null`. Membership, never a truthy string: an arm this build does not know
  // is an unmeasured arm, and §∅ forbids one standing in for a measured one.
  /* SPN-1B · report 356 A1 — THE CAST CARRIES THE MEMBERSHIP TEST, rather than widening the contract.
     The two vocabularies above are typed arrays now, so a third arm must be declared there and in
     `GangliorTiming` before this line can return it. The test on the next line is the proof the cast
     rests on: a string outside the array leaves as `null`, which is what §∅ asks of an unmeasured arm. */
  /** @returns {"end-to-end-median"|"single-window"|null} */
  function _tbArm(v) {
    var known =
      typeof v === 'string' &&
      PPM_ESTIMATORS.some(function (k) {
        return k === v;
      });
    return known ? /** @type {"end-to-end-median"|"single-window"} */ (v) : null;
  }

  /** @returns {GangliorTiming} the fifteen-key block, every key present, refused or measured */
  function timingBlock(opts) {
    opts = opts || {};
    var ax = opts.hostAxis || null;
    var ok = !!(ax && ax.ok);
    /* THE PROVENANCE TEST, READ FROM THE PRODUCER. `independent` compares the host column against the
       device column, so a counter synthesised as `index x an assumed rate` reads MORE independent the
       coarser the fabrication, and a consumer that decides on `independent` alone has no provenance
       test at all. `clock.js` publishes `deviceDrawn` beside it for exactly that reason. A node that
       already owns the verdict passes it here; a node that passes nothing gets the axis's own
       `deviceDrawn` rather than a bare `independent`, and an axis that publishes neither leaves this
       null, which under-claims to `host` below. */
    var drawn = opts.drawn !== undefined ? opts.drawn : ax && ax.deviceDrawn !== undefined ? ax.deviceDrawn : null;
    var why = [];

    var src;
    if (typeof opts.timingSource === 'string' && TIMING_SOURCES.indexOf(opts.timingSource) >= 0) {
      src = opts.timingSource;
    } else if (!ax) {
      src = 'device-only';
    } else if (!ok) {
      // Refused. A device column measured to be real still carries the recording; a drawn or
      // unmeasured one leaves nothing, and `pat-gate.js` refuses on exactly that value.
      src = drawn === false ? 'device' : 'none';
    } else if (drawn !== false) {
      src = 'host';
    } else {
      // API sweep F230 — an UNMEASURED `independent` may not reach the top tier either.
      src = ax.independent === false ? 'device' : ax.independent === true ? 'device+host' : 'host';
    }

    var independent;
    if (!ax)
      independent = false; // no host column ⇒ measured: there is no second clock here
    else if (ok && ax.independent != null) independent = ax.independent === true;
    else independent = null;

    if (!ax) why.push('no host stamp column on this input, so there is no second clock to discipline the device rate against');
    else if (!ok) why.push('the host axis refused: ' + (ax.reason || 'the spine named no reason'));
    else if (ax.independent == null) why.push('the host axis published no independence verdict');
    /* ── AND WHEN THE AXIS DID LOOK, AND THE ANSWER WAS NEGATIVE (residue row
       `2026-10-30-a-timing-block-that-names-no-timebase-states-no-reason`) ──
       The three clauses above all fire on an ABSENCE: no host column, a refusal, no verdict. An axis
       that ran, measured its anchors and found no second clock takes none of them, so the most
       negative `timingSource` this block can publish arrived beside `reason: null` — the one state a
       consumer most needs a sentence for. Measured in `synthetic_motiondex_golden.node-export.json`:
       `timingSource:'none'`, `independent:false`, `anchors:32`, `reason:null`, over a node axis
       carrying `deviceDrawn:true`, `drawnShare:0.7097` and `spreadMs:0.924`.
       BOTH clauses fire, and neither is the other's `else`: `drawnReason` answers "is the DEVICE
       column a clock" while `inertReason` answers "is the HOST column real" — the split `clock.js`
       states beside the two fields — and MotionDex's golden carries both at once. The producer's own
       sentence is quoted where it wrote one; a node that passed `opts.drawn` by hand, and an axis
       object older than those fields, get the fallback instead. */
    if (ok && drawn === true) why.push(ax.drawnReason || 'the device axis is drawn — a synthesised counter, not a clock, so there is no second timebase to discipline the rate against');
    /* THE UNMEASURED HALF OF THE SAME TRI-STATE. The clause above fires on a verdict; this one fires
       on the ABSENCE of one, and §∅ owes a sentence wherever a measurement goes null below. An axis
       that published no `deviceDrawn`, and a node that forwarded a non-boolean, were never tested,
       and "never tested" must not collapse into "it is a clock". */
    if (ok && drawn !== true && drawn !== false) why.push('whether the device column is a clock is UNMEASURED, so no rate is published against it');
    if (ok && ax.independent === false) why.push(ax.inertReason || 'host ≡ device — the host column tracks the device column inside one stamp quantum, so it is not an independent clock');

    var resyncs = _tbCount(opts.resyncs);
    var seams = _tbCount(opts.seams);
    /* DECOUPLED 2026-10-30 — residue row
       `2026-10-30-the-timing-block-says-nobody-looked-beside-a-seam-scan-that-did`.
       The inheritance `seams = resyncs` was sound while every seam detector WAS a counter-step
       detector. U3 of DEVICE-TIME-HANDLING ended that: OxyDex and PulseDex scan their own stamp
       intervals for a seam and detect no counter step at all. A borrowed count therefore published
       a number neither node measured, and the single clause below told a consumer that a node which
       HAD scanned looked for nothing. The two counts are independent measurements now, and each is
       `null` only when its own instrument did not report.
       A node whose scan RAN and could not answer passes `seamsReason`, so "never looked" and
       "looked and refused" stay distinguishable instead of collapsing into one sentence. */
    var seamsReason = seams == null && typeof opts.seamsReason === 'string' && opts.seamsReason ? opts.seamsReason : null;
    var noResyncs = resyncs == null;
    var neverScanned = seams == null && !seamsReason;
    if (noResyncs && neverScanned) why.push('this node looks for neither device-clock resyncs nor axis seams, so both counts are unknown rather than zero');
    else if (noResyncs) why.push('this node does not look for device-clock resyncs, so that count is unknown rather than zero');
    else if (neverScanned) why.push('this node does not scan for axis seams, so that count is unknown rather than zero');
    if (seamsReason) why.push('the axis-seam scan reported no count: ' + seamsReason);

    /* ── THE RATE THE CORRECTION IS ABOUT (residue row
       `2026-10-29-the-timing-block-publishes-every-fact-about-the-rate-except-the-rate`) ──
       Every key above describes a rate correction: the anchors behind it, the `ppm` it measured, the
       span that ppm rests on, whether a second clock exists at all. None of them is the rate. Two
       nodes divide `fs` by `1 + ppm / 1e6` (`ppgdex-dsp.js:1273`, `ecgdex-dsp.js:5472`) and the
       comment at `ecgdex-dsp.js:5477` names four consumers that spend `fs` AS a rate, so the number
       is load-bearing rather than diagnostic — and a reader of either export could not say what the
       rate was, what it became, or whether the division reached it.
       THE BLOCK COMPUTES NONE OF THE THREE. It reads them from `opts`, exactly as it reads `seams`
       and `resyncs`: the node owns the measurement, and a shared builder that inferred one would
       publish a number no node measured (the `seams = resyncs` inheritance U3 ended).
       `null`, never `0`, where a node spends no sample rate — GlucoDex and CPAPDex sample on their
       own schedule, so the field cannot be universal and an absent rate is absent, not zero. */
    var rate = _tbRate(opts.rate);
    var rateRaw = _tbRate(opts.rateRaw);
    // A verdict, not a count: anything but a real boolean is "nobody said", which is `null`.
    var rateApplied = typeof opts.rateApplied === 'boolean' ? opts.rateApplied : null;
    /* A REFUSED CORRECTION OWES THE GATE THAT REFUSED IT — the `seamsReason` discipline one block up.
       `rateApplied:false` alone cannot separate a span too short to resolve a crystal from a rate
       quantised back out at the published step, and those are different problems with different
       remedies. The sentence is the node's; a node that passes none gets no clause here, because a
       stock string would read as a measurement this block never made. */
    if (rateApplied === false && typeof opts.rateReason === 'string' && opts.rateReason) why.push('the rate correction did not reach the published rate: ' + opts.rateReason);

    /* ── A RATE OVER A DRAWN OR UNMEASURED DEVICE COLUMN IS AN ABSENCE (§∅; residue row
       `2026-11-03-the-shared-timing-block-quotes-a-rate-over-a-drawn-axis`) ──
       `ppm` and `spanPpm` are the divergence of the host clock from the DEVICE column. A column
       written as `index × an assumed rate` has no oscillator behind it, so that divergence describes
       the writer's arithmetic and not a crystal. This block already held the verdict: it routes a
       drawn or unmeasured axis to `timingSource:'host'` and writes the cause into `reason` — and then
       published the number beside that sentence.
       TRI-STATE, and the middle state is not "it is a clock": `false` is the only verdict that
       quotes a rate, because an axis that published none was never tested.
       THIS IS A BACKSTOP, NOT THE FIRST LINE. All three axis-carrying publishers already null both
       figures at their own boundary (`ppgdex-dsp.js` `:1824`, `ecgdex-dsp.js` `_ecgPubRate`,
       `motiondex-dsp.js` `_mdPubRate`), and each names the measurement at `clock.js:623-640` for
       keeping it there: folding `deviceDrawn` into the spine's own `ok`/`independent` was tried and
       reverted, because a synthetic fixture legitimately uses a uniform device axis and is
       indistinguishable from a fabricated one. THAT MEASUREMENT DOES NOT BIND THIS GUARD — it
       touches neither `ok` nor `independent` nor the correction, only the QUOTE, at the publication
       boundary the row names. A ninth node that forwards a raw axis inherits the discipline here
       instead of re-deriving it a fourth time.
       MEASURED BYTE-NEUTRAL over the 449 committed node-exports: 10 publish a rate and every one of
       them carries a `deviceDrawn` verdict of `false` at its publisher, 2 carry `true` and already
       publish nulls, and 13 carry no axis at all. The fixture leg of the parity group holds that.
       NO `drawnColumn` KEY HERE, deliberately, and against the row's stated remedy shape. Every
       caller nulls the figures upstream, so this block never holds the numbers one would carry: a
       `drawnColumn` of two nulls is an empty container standing in for an absence, the shape §∅
       forbids. The figures survive where they were measured, under `recording.hostAxis.drawnColumn`,
       and the fifteen-key parity this block exists to keep gains no conditional key. */
    var quotable = ok && drawn === false;

    /* ── A RATE WITH NOTHING THAT SIZES IT (residue rows
       `2026-11-16-the-shared-timing-block-publishes-a-rate-with-nothing-that-sizes-it` and
       `2026-11-16-the-host-axis-estimator-name-reaches-no-consumer`) ──
       The block published `ppm` with `anchors` and `spanMs` beside it, and §7 asks for exactly that
       pair. The pair cannot size the rate: the spread is set by the host-jitter AMPLITUDE, which
       neither number carries. Measured 2026-11-16 at ECGDex's own 391-anchor geometry over 60 s: the
       per-draw spread is 31 to 33 ppm against a planted 50, which is 62 to 66 per cent of the value,
       while `ok` read true on 400 of 400 draws and no field said the rate was unresolved.
       THE SPINE ALREADY COMPUTES BOTH MISSING FACTS, and until now neither reached a consumer.
       `stability.ppmUncertainty` (`clock.js:1001`) is σ_y at the recording's own span in ppm, and
       `clock.js` states the rule beside it: quote the ppm WITH this or not at all. It tracks the
       spread's one-over-span scaling exactly and over-states it by about 7.65, so it is a
       CONSERVATIVE BOUND and not the estimator's standard error. `ppmEstimator` names which arm
       produced the number, because the two arms carry different biases and the value cannot say.
       ⚠ BOTH ARE UNCONDITIONAL KEYS, `null` where this block quotes no rate — a conditional key
       would break the parity the key set exists to keep, and an empty container standing in for an
       absence is the shape §∅ forbids.
       ⚠ `ppmUncertainty` IS NULL ON AN INERT HOST COLUMN BY CONSTRUCTION: `clock.js` computes no
       Allan curve where `independent` is false, and that axis still quotes a rate here. The clause
       below names that absence rather than letting the reader infer a tight figure from silence. */
    var arm = quotable ? _tbArm(ax.ppmEstimator) : null;
    var ppmU = quotable ? _tbNum(ax.stability ? ax.stability.ppmUncertainty : null) : null;
    var quoted = quotable && _tbNum(ax.ppm) !== null;
    if (quoted && ppmU === null) why.push('nothing here sizes the published ppm: the spine measured no sigma-y curve on this axis, so the rate travels without its spread');
    if (quoted && arm === null) why.push('the published ppm names no estimator arm, so a reader cannot tell which of the two documented biases applies to it');

    /* THE RATE'S OWN PROVENANCE (DW-1, Tern batch 121 A2). `timingSource` names what disciplines the
       axis. `fsSource` names where the node's sample rate came from: `'assumed'` for a nominal
       fallback, a measured label otherwise. The node owns that vocabulary, so this block carries the
       label verbatim and checks only that it is a non-empty string. ECGDex falls back to 130 Hz with
       `fsSource:'assumed'`, and before this key no export clock block said so.
       `null` means the node stated no label: a node without a fixed sample rate, or one that does not
       pass it yet. It is a label, not a measurement, so it owes no clause in `reason`. */
    var fsSource = typeof opts.fsSource === 'string' && opts.fsSource ? opts.fsSource : null;

    return {
      timingSource: src,
      independent: independent,
      anchors: ok ? _tbCount(ax.n != null ? ax.n : ax.anchors) : null,
      spanMs: ok ? _tbNum(ax.spanMs) : null,
      ppm: quotable ? _tbNum(ax.ppm) : null,
      spanPpm: quotable ? _tbNum(ax.spanPpm) : null,
      ppmEstimator: arm,
      ppmUncertainty: ppmU,
      resyncs: resyncs,
      seams: seams,
      rate: rate,
      rateRaw: rateRaw,
      rateApplied: rateApplied,
      fsSource: fsSource,
      reason: why.length ? why.join('; ') : null
    };
  }

  var DexExport = {
    exportName: exportName,
    seriesDays: seriesDays,
    windowDays: windowDays,
    EXPORT_KINDS: EXPORT_KINDS,
    scrubExport: scrubExport,
    _scrubWith: _scrubWith,
    coverageFromSegments: coverageFromSegments,
    timingBlock: timingBlock,
    TIMING_SOURCES: TIMING_SOURCES,
    PPM_ESTIMATORS: PPM_ESTIMATORS
  };
  root.DexExport = DexExport;
  // app/back-compat bare globals (the apps call exportName(...) directly, like fmtDate/fmtClock)
  root.exportName = exportName;
  root.EXPORT_KINDS = EXPORT_KINDS;
  root.dexScrubExport = scrubExport; // bare global — the shared scrub every node's app reaches (D1)
  if (typeof module !== 'undefined' && module.exports) module.exports = DexExport;
})(typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : /** @type {any} */ (this));
