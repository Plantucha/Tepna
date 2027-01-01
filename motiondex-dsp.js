/* ════════════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   MotionDex · DSP  (motiondex-dsp.js)
   ────────────────────────────────────────────────────────────────────────
   One signal: inertial MOTION (IMU). Ingests the Polar Sensor Logger IMU
   streams — Verity Sense + H10 chest ACC / GYRO / MAGN — on the Clock
   Contract and computes the SINGLE-SIGNAL motion metrics:
     · body position   (gravity-vector decomposition → supine/lateral/prone/upright)
     · actigraphy      (de-gravitated activity counts, movement / immobility epochs)
     · respiratory effort (chest-ACC thoraco-abdominal effort waveform + rate)
     · motion SQI      (flatline / sensor-off / clip flags → Ganglior `conf`)

   Cross-sensor fusions (apnea typing = motion×desat, sleep staging = motion×HRV,
   motion-gated HRV) live in the Integrator and CONSUME this node's export —
   NOT here. Keep MotionDex honest to its one signal.

   Parsing mirrors ppgdex-dsp.js `parseSensorXYZ` (the shared Polar idiom);
   timestamps DELEGATE to DexClock (Clock Contract, single-sourced in clock.js).
   100% local — nothing leaves the browser. Exposes window.MOTIONDSP / window.MotionDex.
   ════════════════════════════════════════════════════════════════════════ */
(function (global) {
  'use strict';

  // ─── Clock Contract — delegate the PARSER to the single-sourced clock.js (co-loads first);
  //     display helpers are local getUTC* per §5 (DexClock exposes only the parser family).
  var parseTimestamp = DexClock.parseTimestamp;
  function p2(v, w) {
    v = String(v);
    while (v.length < (w || 2)) v = '0' + v;
    return v;
  }
  function fmtClock(ms) {
    if (ms == null) return null;
    var d = new Date(ms);
    return p2(d.getUTCHours()) + ':' + p2(d.getUTCMinutes()) + ':' + p2(d.getUTCSeconds());
  }

  // ─── small helpers (avoid spread on large arrays) ──────────────────────────
  function mean(a) {
    var s = 0,
      n = a.length;
    if (!n) return NaN;
    for (var i = 0; i < n; i++) s += a[i];
    return s / n;
  }
  function median(a) {
    if (!a.length) return NaN;
    var b = Array.prototype.slice.call(a).sort(function (x, y) {
      return x - y;
    });
    var m = b.length >> 1;
    return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2;
  }
  // The same median for one array of a whole night: a typed sort, where `median` calls a comparator.
  function medianOfNight(a) {
    if (!a.length) return NaN;
    var b = Float64Array.from(a).sort(),
      m = b.length >> 1;
    return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2;
  }
  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }
  // centred moving average (odd-ish window); returns Float32Array same length
  function movavg(arr, w) {
    var n = arr.length,
      out = new Float32Array(n);
    if (w < 1) w = 1;
    var half = w >> 1,
      acc = 0,
      i;
    for (i = 0; i < n; i++) {
      acc += arr[i];
      if (i >= w) acc -= arr[i - w];
      // running window [i-w+1 .. i]; recentre by shifting index
      var j = i - half;
      if (j >= 0) out[j] = acc / Math.min(w, i + 1);
    }
    // tail fill
    for (i = Math.max(0, n - half); i < n; i++) out[i] = out[i] || arr[i];
    for (i = 0; i < n; i++) if (!isFinite(out[i])) out[i] = arr[i];
    return out;
  }

  // ════════════════════════════════════════════════════════════════════════
  //  PARSE — Polar Sensor Logger IMU stream
  //  header:  Phone timestamp;sensor timestamp [ns];X [mg];Y [mg];Z [mg]      (ACC)
  //           Phone timestamp;sensor timestamp [ns];X [dps];Y [dps];Z [dps]   (GYRO)
  //           …[µT]…                                                          (MAGN)
  //  row:     2026-06-10T21:15:41.382;599628005694359040;-580;573;529
  //  Phone timestamp = ISO-8601 no-zone → floating tMs via DexClock (Clock Contract §2.3).
  //  sensor ns = Polar monotonic device counter → precise inter-sample Δ (relNs).
  // ════════════════════════════════════════════════════════════════════════
  var UNIT_RE = /\[\s*(mg|dps|deg\/s|µT|uT|g|G)\s*\]/i;
  function streamKindFromHeader(headerLine) {
    var h = (headerLine || '').toLowerCase();
    var m = (headerLine || '').match(UNIT_RE);
    var unit = m ? m[1] : null;
    // GYRO — angular rate.
    if (/dps|deg\/s/.test(h)) return { kind: 'gyro', unit: unit || 'dps' };
    // MAGNETOMETER — µT/uT, a MAGN header, OR Gauss `[G]`. DEEP-AUDIT-II §7.9: a capital-G `[G]` is GAUSS,
    // a MAGNETIC unit — NOT gravity 'g'/'mg'. The old acc branch `/mg|(^g$)|G/` matched it and returned
    // {kind:'acc', unit:'G'}, so a real Polar-Sense `X [G]` MAGN file was typed as acceleration and read as
    // gravity-g by toG. CASE is the discriminator (UNIT_RE's /i capture preserves it): `unit==='G'` is Gauss,
    // `'g'` is gravity. Gauss → µT (1 G = 100 µT, CLAUDE.md §📏) is applied at the parse boundary below.
    if (/µt|ut/i.test(h) || /magn/.test(h) || unit === 'G') return { kind: 'mag', unit: unit === 'G' ? 'G' : unit || 'µT' };
    // ACC — milli-g (mg, case-insensitive: a `[mG]` header is still milli-g) or gravity-g (lowercase g).
    if (unit && /^mg$/i.test(unit)) return { kind: 'acc', unit: 'mg' };
    if (unit === 'g') return { kind: 'acc', unit: 'g' };
    if (/\[\s*mg\s*\]/i.test(h)) return { kind: 'acc', unit: 'mg' };
    // SI acceleration — an m/s² header is real acceleration, not milli-g (1 g = 9.80665 m/s²).
    if (/m\/s\^?2|m\/s²|ms-2/i.test(h)) return { kind: 'acc', unit: 'm/s2' };
    /* §2.2 — an UNRECOGNISED unit is not milli-g, it is UNKNOWN. Returning 'mg' here meant any header
       we do not recognise was silently scaled as milli-g; an m/s² file would have read 9.8× low with
       no flag. Saying `unit: null` is the honest answer and lets the magnitude oracle below decide,
       instead of a default quietly asserting a unit nobody read. (Reachability, stated plainly: every
       ACC file in both corpora is `[mg]`, and capture-host/writers.py hardcodes it, so this path has
       no producer today — it is the SILENT DEFAULT that is the defect, not an observed miscount.) */
    return { kind: 'acc', unit: null };
  }
  // Filename stream token (ACC / GYRO / MAGN), tolerant of Polar Sensor Logger "(1)" re-downloads.
  function streamKindFromName(name) {
    var m = /_(ACC|GYRO|MAGN?|MAG)\b/i.exec(name || '');
    if (!m) return null;
    var t = m[1].toUpperCase();
    if (t === 'ACC') return 'acc';
    if (t === 'GYRO') return 'gyro';
    return 'mag'; // MAG / MAGN
  }

  // ── Column indices come from the HEADER, never from fixed positions ──────────────────────────────
  // Layouts legitimately vary and will keep varying. Our capture host emitted an extra
  // `timestamp [ms]` column before 2026-07-18 11:43 and not after; Polar Sensor Logger's own PPG
  // header reads `channel 0..2` where ours once read `ppg0..2`; and per-stream RATE SELECTION means
  // more variants are expected, not exceptional. A fixed index silently SHIFTS when a column appears:
  // measured on 478 real pre-11:43 files, `x` received the millisecond value, `y` received true X,
  // `z` received true Y, and true Z was discarded — with no error anywhere.
  function xyzColsFromHeader(headerLine) {
    var p = String(headerLine || '').split(';');
    var idx = { x: -1, y: -1, z: -1, ns: -1, phone: -1 };
    for (var i = 0; i < p.length; i++) {
      var h = p[i].trim().toLowerCase();
      if (/^x(\s|\[|$)/.test(h)) idx.x = i;
      else if (/^y(\s|\[|$)/.test(h)) idx.y = i;
      else if (/^z(\s|\[|$)/.test(h)) idx.z = i;
      else if (/sensor\s+timestamp/.test(h)) idx.ns = i;
      else if (/phone\s+timestamp/.test(h)) idx.phone = i;
    }
    return idx.x >= 0 && idx.y >= 0 && idx.z >= 0 ? idx : null;
  }
  /* HOW MANY OF THE THREE AXES A HEADER NAMES. One or two is a header that WROTE a column map and
     left it incomplete, which is a refusal and not a headerless file: the tail map would read the
     wrong columns under a header that said otherwise (Tern batch 51, C3). */
  function xyzAxesNamed(headerLine) {
    var p = String(headerLine || '').split(';'),
      n = 0,
      seen = { x: 0, y: 0, z: 0 };
    for (var i = 0; i < p.length; i++) {
      var m = /^([xyz])(\s|\[|$)/.exec(p[i].trim().toLowerCase());
      if (m && !seen[m[1]]) {
        seen[m[1]] = 1;
        n++;
      }
    }
    return n;
  }
  /* ∅ THE TAIL MAP KNOWS THE AXES, NOT THE STAMPS. XYZ is always the tail, so a leading column cannot move
     the axes, but it moves both stamp fields, and the map used to name them `phone: 0` and `ns: 1`
     regardless. Row `2026-12-04-the-xyz-tail-map-pins-the-axes-and-guesses-both-stamp-columns` owns it:
     a leading index column read `relNs NaN` and `tMs null`, and a leading host epoch read a `tMs` 4 h
     before the row's own stamp. The device counter is an unsigned integer in every layout this reader
     knows (the consumer reads it with `BigInt`), so a pinned row whose field 1 is not one has its stamps
     elsewhere. The map then refuses the layout and the caller counts the rows, in place of a guess. */
  function tailStampsFit(p) {
    return /^\s*\d+\s*$/.test(p.length > 1 ? p[1] : '');
  }
  // Fallback for a headerless/unknown file: the LAST THREE numeric columns. The AXES are right for BOTH
  // the 5- and 6-column layouts and for any future LEADING column, because XYZ is always the tail. The
  // STAMPS are not: they sit at 0 and 1 only in the layouts this reader knows, so `tailStampsFit` refuses
  // any other layout and the caller counts the rows.
  function xyzColsByTail(p) {
    var nums = [];
    for (var k = 0; k < p.length; k++) {
      if (isFinite(parseFloat(p[k]))) nums.push(k);
    }
    if (nums.length < 3 || !tailStampsFit(p)) return null;
    return { x: nums[nums.length - 3], y: nums[nums.length - 2], z: nums[nums.length - 1], ns: 1, phone: 0 };
  }
  /* THE TAIL COLUMN MAP PINS ONCE, FROM A BOUNDED PREFIX — never per row.
     `xyzColsByTail` reads the last three NUMERIC fields of the row it gets. On a HEADERLESS file the
     caller used to re-run it for every row, so one non-numeric axis field left two numeric axis fields
     and the map SHIFTED by one column: the device timestamp became `x`. Every value stayed finite, so
     no finite check could see it. Row `2026-11-08-a-headerless-acc-row-with-a-junk-axis-shifts-the-axes`
     owns that defect. Measured on the 6-column layout, the shifted triple is also PLAUSIBLE
     (`[20, -206, 756]` mg from a `timestamp [ms]` column), so a range test cannot see it either.
     The pin reads at most 32 data rows and takes the FIRST row with the MOST numeric fields. A row
     with a junk axis field has one fewer, so it can never pin the map. A strict "every field numeric"
     test would be wrong instead: a phone stamp that `parseFloat` refuses would then pin nothing and
     lose the whole file. After the pin, a junk field yields NaN at the RIGHT column, and the finite
     check drops the row and counts it. */
  var XYZ_TAIL_PIN_ROWS = 32;
  function xyzColsPinnedFromPrefix(lines) {
    var best = null,
      bestNums = -1,
      seen = 0;
    for (var i = 0; i < lines.length && seen < XYZ_TAIL_PIN_ROWS; i++) {
      var t = String(lines[i]).trim();
      if (!t || /timestamp/i.test(t)) continue;
      var p = t.split(';');
      if (p.length < 5) continue;
      seen++;
      var n = 0;
      for (var k = 0; k < p.length; k++) {
        if (isFinite(parseFloat(p[k]))) n++;
      }
      if (n > bestNums) {
        bestNums = n;
        best = p;
      }
    }
    return best ? xyzColsByTail(best) : null;
  }
  /* Full-scale bounds per stream kind — the widest range the hardware can express, so a real reading
     is never rejected and a decode artifact never survives. ACC 16 g (the widest Polar/Verity ACC
     range), GYRO 2000 dps, MAG 4900 µT (and 49 G before the Gauss→µT normalisation below).
     UNKNOWN KIND ⇒ a deliberately generous absolute bound: this must fail toward accepting real data,
     never toward silently dropping a stream we simply did not label. */
  function xyzPlausible(x, y, z, headerKind) {
    var kind = headerKind && headerKind.kind,
      unit = (headerKind && headerKind.unit) || '';
    var lim;
    if (kind === 'acc')
      // §2.2 interaction: an acc stream whose unit is UNKNOWN must not be bounded as if it were g —
      // that would reject every row of a milli-g file before `inferAccUnit` ever sees it, converting an
      // honest "unknown unit" into an empty stream. Bound only the absurd until the unit is known.
      lim = /^mg$/i.test(unit) ? 16000 : unit === 'm/s2' ? 160 : unit === 'g' ? 16 : 1e7;
    else if (kind === 'gyro') lim = 2000;
    else if (kind === 'mag') lim = /^G$/.test(unit) ? 49 : 4900;
    else lim = 1e7; // unlabelled stream: bound only the physically absurd
    return Math.abs(x) <= lim && Math.abs(y) <= lim && Math.abs(z) <= lim;
  }
  /* Bounds for the mid-file resync discriminator below — the SAME numbers ECGDex uses
     (`ECG_RESYNC_BOUND_MS` / `ECG_GAP_CEIL_MS`), because the two nodes are reading the same step in
     the same device's two files and a second constant would eventually disagree with the first. */
  var MOTION_RESYNC_BOUND_MS = 60000;
  /* A STEP THE BOUND ABOVE LETS PASS STILL SPOILS A RATE. Under 60 s the axis is not split, and the
     rate then reads the step divided by the span. This is `ECG_AXIS_MAX_STEP_MS` with the same value,
     and its derivation stands beside it in ecgdex-dsp.js. It withholds the quoted rate only:
     `correctionAt` interpolates, so no sample moves. */
  var MOTION_AXIS_MAX_STEP_MS = 1000;
  var MOTION_GAP_CEIL_MS = 86400000;
  /* A COUNTER THAT LOSES TIME (`_mdCounterWatch`). The two clocks are compared over blocks of host
     time, because Bluetooth delivers rows in bursts and one row pair says little. A block counts only
     when the two clocks disagree by more than 5 % of it: `DexClock.hostAxis` accepts a rate up to that
     bound (`CK_AXIS_MAX_PPM`) and corrects it, so a slower drift is the axis's work and not a loss. */
  var MOTION_COUNTER_BLOCK_MS = 60000;
  var MOTION_COUNTER_RATE_FRAC = 0.05;
  /* ANCHOR CADENCE for the host-disciplined axis (`_mdHostDiscipline`). 100 rows is ~3.8 s at 26 Hz
     and ~1.9 s at 52 Hz — the same cadence in TIME that ECGDex samples at (`AXIS_EVERY = 500`,
     "~3.8 s at 130 Hz"), which is the invariant that matters here: `hostAxis` smooths with a running
     median of FIXED WIDTH 21 ANCHORS, so one row stride across two different sample rates would
     smooth over two different spans. At this cadence the smoother spans ~80 s on both nodes. */
  var MOTION_AXIS_EVERY = 100;
  /* ── THE ACC VALIDITY SIDECAR (SAMPLE-VALIDITY-ENVELOPE §3.2, "acc" row) ─────────────────────
     `…_ACCRUNS.txt`, written beside every Polar `_ACC.txt`. Spans are keyed by the writer's own
     `Phone timestamp` + `dur_ms`, NOT by `first_index`: this parser drops implausible rows
     (`_implausibleDropped`), so our array index is not the writer's sample index and an
     index-keyed intersection would silently slide. Time is the frame both sides agree on.

     ⚠️ THE REFUSAL KEYS ON THE SPAN AND THE FILE'S OWN `min_run`, NEVER ON `class=`. Measured
     2026-09-25 over the real corpus: the same Polar ACC channel reads `class=held` in a 2026-09-08
     sidecar (`held_top2_share=0.95`) and `class=variable` in a 2026-09-23 one (0.85 + exit/confirm).
     The older verdict is the inverted misclassification `HELD_MIN_RUN = 2` exists to prevent — a
     stream where nothing repeats has every run at length 1 and scores a perfect concentration. So
     `class` is not comparable across writer generations, and a refusal keyed on it would inherit a
     retired bug from every old file. The zero-order hold that genuinely repeats 6-7x by design is
     the O2Ring's `accraw`, a DIFFERENT stream from this one. */
  function parseAccRuns(text) {
    /* ∅ A PRESENT, EMPTY SIDECAR IS NOT AN ABSENT ONE (owner-deputy ruling 2026-11-26, board
       #9027; the full reading sits on `parsePinnedRuns` in `ppgdex-dsp.js`). The writer stamps its
       own `# stream=… rule=…` header the moment it opens a new file, and that header sits in a
       64 KB buffer, so a capture that stopped before the first flush leaves exactly 0 bytes. The box
       side already names that state (`capture-host/solid_night_inputs.py` `_sidecar_unflushed`), and
       a HEADER-ONLY file is the other fact — a rule stated and no run found — which still parses
       below. So an ABSENT text answers `null`, and an EMPTY one answers a NAMED REFUSAL: the
       validity is absent here, and it is never zero runs. */
    if (typeof text !== 'string') return null;
    if (!text.trim()) return { err: 'sidecar-empty' };
    var out = /** @type {any} */ ({ params: null, minRun: null, spans: [], rows: [], malformed: false, malformedRows: 0, emitted: 0, examined: null, sawHeader: false, comparable: false });
    var lines = String(text).split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line) continue;
      if (line.charAt(0) === '#') {
        if (!out.params && /\bstream=/.test(line) && /\bmin_run=/.test(line)) {
          out.params = line.replace(/^#\s*/, '');
          var mr = /\bmin_run=(\d+)/.exec(line);
          if (mr) out.minRun = +mr[1];
        }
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
        out.malformedRows++;
        continue;
      }
      var stamp = parseTimestamp((c[0] || '').trim());
      // an empty duration is no duration: `+''` is 0, and the row then gave a span of 0 ms
      var dur = c[5].trim() ? +c[5] : NaN;
      var n = +c[4];
      if (!stamp || !isFinite(dur) || dur < 0 || !isFinite(n) || n <= 0) {
        out.malformed = true;
        out.malformedRows++;
        continue;
      }
      out.rows.push({ channel: (c[1] || '').trim(), value: +c[2], n: n });
      out.spans.push({ t0Ms: stamp.tMs, t1Ms: stamp.tMs + dur, channel: (c[1] || '').trim() });
      out.emitted++;
    }
    /* No rule line ⇒ nothing to compare against. An EMPTY file that DOES carry its rule is a real
       observation at that rule — the writer looked and emitted nothing — and one 2026-09-24 Verity
       ACCRUNS is 0 bytes, which is neither. Three states, kept apart. */
    out.comparable = out.minRun != null;
    return out;
  }

  /* ════ THE BOX'S CLOCK-SEAM SIDECAR FOR THE ACC STREAM ══════════════════════════════════════════
     SEAM-SIDECAR-CONSUMPTION §4, residue row
     `2026-11-05-four-clock-carrying-nodes-still-read-no-seam-sidecar`. `capture-host/writers.py`
     constructs a `_SeamSidecar` for EVERY device-clocked stream, so an H10 or Verity night writes
     `…_ACCSEAMS.txt` beside its `…_ACC.txt`, and this node read none of it: `motiondex-app.js`
     classified the name to `null` and dropped the file, and `signal-orchestrate` carried no ACC seam
     lane, so the counter-step scan below was the node's only seam instrument.

     🔴 THE TWO INSTRUMENTS DISAGREE BY CONSTRUCTION, which is why the sidecar is worth reading.
     `_clockResyncs` is a DATA finding — a step in the device counter the file carries. The sidecar is
     an ARRIVAL finding — the two clocks compared when the notification landed. A seam the box saw at
     arrival can leave no step in the bytes, so this node's own scan reading zero is not evidence of a
     clean night. The owner ruled on 2026-11-05: a night with no sidecar reads seams UNKNOWN, never
     zero, and a window spanning a recorded seam refuses.

     The reader is NODE-LOCAL, beside `parsePpgSeams` and `parseEcgSeams` rather than shared with
     them: the three place on three different axes — a sample axis here, a sample axis at another
     rate on PpgDex, a beat axis on ECGDex — and the format is the cheap half. `idx` and `at_rel_ms`
     are carried as DIAGNOSTICS and must never become the placement: `at_rel_ms` is measured on the
     device axis the seam just broke, and `idx` is a per-writer-session counter that restarts at every
     reconnect while the file appends. */
  function parseAccSeams(text) {
    /* ∅ A PRESENT, EMPTY SIDECAR IS NOT AN ABSENT ONE (owner-deputy ruling 2026-11-26, board
       #9027; the full reading sits on `parsePinnedRuns` in `ppgdex-dsp.js`). The writer stamps its
       own `# stream=… rule=…` header the moment it opens a new file, and that header sits in a
       64 KB buffer, so a capture that stopped before the first flush leaves exactly 0 bytes. The box
       side already names that state (`capture-host/solid_night_inputs.py` `_sidecar_unflushed`), and
       a HEADER-ONLY file is the other fact — a rule stated and no seam found — which still parses
       below. So an ABSENT text answers `null`, and an EMPTY one answers a NAMED REFUSAL: the
       validity is absent here, and it is never zero seams. */
    if (typeof text !== 'string') return null;
    if (!text.trim()) return { err: 'sidecar-empty' };
    var out = /** @type {any} */ ({
      params: null,
      rule: null,
      stream: null,
      boundMs: null,
      basis: null,
      // the header's own `device_axis=` token, or null when it carried none — see the lift below
      deviceAxis: null,
      sessions: [],
      seamsReported: null,
      examined: null,
      rows: [],
      dataRows: 0,
      malformed: 0,
      rejected: 0,
      rejectedReasons: [],
      sawHeader: false,
      comparable: false,
      /* Whether the sidecar's HEADER names a stream this node reads. See the assignment after the row
         loop for why the row-loop refusal cannot answer this. */
      streamKnown: true,
      placedNone: false
    });
    var lines = String(text).split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line) continue;
      if (line.charAt(0) === '#') {
        /* The parameter line is the one carrying BOTH `stream=` and `bound_ms=`. Keyed on the PAIR
           because the writer's `# pmd stream=…` and `# final stream=…` lines also carry a stream, and
           a first-comment-wins rule would read the negotiated PMD rate as the seam threshold. */
        if (!out.params && /\bstream=/.test(line) && /\bbound_ms=/.test(line)) {
          out.params = line.replace(/^#\s*/, '');
          var st = /\bstream=(\S+)/.exec(line);
          if (st) out.stream = st[1].trim().toLowerCase();
          var bm = /\bbound_ms=(\d+(?:\.\d+)?)/.exec(line);
          if (bm) out.boundMs = +bm[1];
          var rl = /\brule=(\S+)/.exec(line);
          if (rl) out.rule = rl[1].trim();
          var bs = /\bbasis=(\S+)/.exec(line);
          if (bs) out.basis = bs[1].trim();
          /* `device_axis=` NAMES WHAT THE DEVICE COLUMN IS, and the writer has emitted it on every
             parameter line since #4468 (`capture-host/writers.py` `DEVICE_AXES`). Four declared
             values: `device-clock`, `host-drawn`, `no-device-column` and `unknown`. A sidecar
             written before that commit carries NO such token, and that absence is `null` rather
             than the writer's own `unknown` — a declared `unknown` is the writer saying it looked,
             and collapsing the two is absence-as-value (§∅). The token travels VERBATIM: a value
             outside the declared set is the writer's programming error, and a reader that folded it
             into a default would hide it. */
          var da = /\bdevice_axis=(\S+)/.exec(line);
          if (da) out.deviceAxis = da[1].trim();
          continue;
        }
        /* `# final stream=<s> seams=<n> examined=<m>` — ONE per writer session, so a night that
           reconnected carries many. SUMMED, never replaced: the last line alone describes the last
           session only. */
        var fseams = /\bseams=(\d+)/.exec(line);
        var fexam = /\bexamined=(\d+)/.exec(line);
        if (fseams && fexam) {
          out.sessions.push({ seams: +fseams[1], examined: +fexam[1] });
          out.seamsReported = (out.seamsReported || 0) + +fseams[1];
          out.examined = (out.examined || 0) + +fexam[1];
        } else if (/^#\s*final\b/.test(line)) out.malformed++;
        continue;
      }
      if (/^phone_ts\s*;/.test(line)) {
        out.sawHeader = true;
        continue;
      }
      var c = line.split(';');
      if (c.length < 7) {
        out.malformed++;
        continue;
      }
      out.dataRows++;
      /* THE WRONG COMPANION IS REFUSED BY WHAT THE FILE SAYS IT IS, never by the name it arrived
         under: the pairing that hands this text in reads a filename, and a stamp-nearest pick can
         hand over another stream's sidecar from the same device. A `_PPGSEAMS.txt` declares
         `stream=ppg` in its own header. A sidecar that names no stream is taken at the caller's
         word — discarding a real observation over a missing header is the worse error. */
      if (out.stream != null && !/^acc/.test(out.stream)) {
        out.rejected++;
        if (out.rejectedReasons.indexOf('stream=' + out.stream) < 0) out.rejectedReasons.push('stream=' + out.stream);
        continue;
      }
      /* The host stamp goes through the ONE parser (§🔒.2) — the writer formats it as zone-free local
         civil time, which IS `tMs`, and `new Date(str)` would read it as an instant in the viewer's
         zone. */
      var ts = parseTimestamp((c[0] || '').trim());
      if (!ts || ts.tMs == null || !isFinite(ts.tMs)) {
        out.rejected++;
        if (out.rejectedReasons.indexOf('unparsed host stamp') < 0) out.rejectedReasons.push('unparsed host stamp');
        continue;
      }
      var dev = +c[2],
        pd = +c[3],
        resid = +c[4],
        hoff = +c[5],
        arel = +c[6],
        idx = +c[1];
      out.rows.push({
        tMs: ts.tMs,
        offsetMin: ts.offsetMin != null ? ts.offsetMin : null,
        idx: isFinite(idx) ? idx : null,
        deviceStepMs: isFinite(dev) ? dev : null,
        phoneDeltaMs: isFinite(pd) ? pd : null,
        residualMs: isFinite(resid) ? resid : null,
        hostOffsetMs: isFinite(hoff) ? hoff : null,
        atRelMs: isFinite(arel) ? arel : null
      });
    }
    /* ∅ — ROWS PRESENT AND NONE KEPT IS NOT A SEAM-FREE STREAM: an empty row list and an unusable
       one read identically downstream unless this flag carries the difference. */
    out.placedNone = out.dataRows > 0 && out.rows.length === 0;
    /* A sidecar that states the bound its rows came from can be compared with anything; one that does
       not is a row list at an unknown threshold. */
    out.comparable = out.boundMs != null;
    /* ⚠ THE WRONG-COMPANION REFUSAL IN THE ROW LOOP ABOVE SITS AFTER `dataRows++`, so a foreign
       sidecar carrying no data row never reaches it. Measured 2026-11-07 over the box archive: 259
       of 263 real sidecars read `seams=0`, so that rail guards the rare file and passes the common
       one. The header names the stream before the loop opens, so the fact belongs here, and
       `_mdSeamState` reads it. An unnamed stream stays the caller's word, exactly as the loop's own
       comment argues. PulseDex has carried the same header-level fact as `basisKnown` since its
       reader landed; that name also folds in whether the stream can hold a device clock, which is a
       PulseDex fact, so this one is named for the single thing it decides. */
    out.streamKnown = out.stream == null || /^acc/.test(out.stream);

    return out;
  }

  /* Attaches a parsed seam sidecar to a ROW ARRAY and hands the same array back. One body, so the
     browser drop road, `compute()`'s text road and the orchestrated frame road reach the same
     validity — the lesson #4413 paid for one node over, where a sidecar wired into the parser missed
     the app's worker road entirely. The same idiom as `_runsSidecar`: hung on the row array, so no
     consumer signature changes and a stream with no sidecar keeps today's bytes exactly.

     `seams` is the `…_ACCSEAMS.txt` BYTES, or an already-parsed sidecar — the frame road hands the
     object across, because `emitAccNodeExport` rebuilds the compute input from the frame and a key it
     did not carry would be a sidecar read and then discarded. */
  function attachAccSeams(rows, seams) {
    if (!rows) return rows;
    var sc = typeof seams === 'string' ? parseAccSeams(seams) : seams && typeof seams === 'object' && Array.isArray(seams.rows) ? seams : null;
    if (!sc) return rows;
    /* ∅ A PRESENT, EMPTY sidecar: absent validity with a named reason, never zero seams. Nothing is
       hung as a sidecar, because an object carrying no rows is not one. */
    if (sc.err) {
      rows._recordedSeams = null;
      rows._recordedSeamsReason =
        'seam sidecar present and empty (' + sc.err + ') — the header is stamped on open, so 0 bytes is a capture that stopped before the first flush: validity ABSENT, never zero seams';
      return rows;
    }
    rows._seamsSidecar = sc;
    /* §∅ — `[]` is the honest answer for a sidecar that examined intervals and recorded no seam, and
       the WRONG answer for one whose rows this reader could not keep. `null` is the absence, and the
       reason names what went unplaced. */
    rows._recordedSeams = sc.placedNone ? null : sc.rows;
    if (sc.placedNone) rows._recordedSeamsReason = 'seam sidecar rows unplaced: ' + (sc.rejectedReasons.join(', ') || 'malformed rows only');
    return rows;
  }

  /* The host stamps go back by 287 ms at most with no step of the clock, so 1 s back is a step.
     LIMIT: steps back that are each smaller are not counted, and their sum stays in the axis. */
  var MOTION_HOST_BACK_MS = 1000;

  /* HOW FAR THE HOST IS BEHIND THE AXIS AT A DEVICE STEP, in ms, 0 or less. The axis goes on at the host stamp
     less this value. The host gives the place, because the counter before the step is another clock state.
     But a host clock that was set back reads less than the axis already holds, and the axis would run back
     over its own samples. Two values can show that, and the one nearer to 0 is right:
       · the stamp less the axis. A small forward step of the counter also makes it negative;
       · `hostBackMs`, the sum of the steps back of the host stamps. A later forward step does not end it.
     So a small forward device step alone gives 0, and the axis goes back to the host. */
  function _seamShiftMs(curMs, prevMs, prevRelMs, hostBackMs) {
    return Math.min(0, Math.max(prevMs - prevRelMs + Math.min(0, curMs - prevMs), hostBackMs));
  }

  /* One mark for one row: a counter step in the row of a host step takes the mark over. */
  function _markClock(marks, idx, tMs, dev, stepMs) {
    if (marks.length && marks[marks.length - 1].idx === idx) marks.pop();
    marks.push({ idx: idx, tMs: tMs, dev: dev, stepMs: stepMs });
  }

  /* THE PLACE OF EACH CLOCK MARK ON THE FINISHED AXIS. A mark is a row where the counter or the host stamp
     stepped. The box writes a row only for a step over 60 s, so a smaller host step is known here alone. */
  function _clockPlaces(marks, t0Ms, relMsAt) {
    var out = [];
    for (var i = 0; i < marks.length; i++) {
      var m = marks[i];
      var rel = relMsAt(m.idx);
      if (t0Ms != null && rel != null && isFinite(rel)) out.push({ idx: m.idx, tMs: m.tMs, axisMs: t0Ms + rel, dev: m.dev, stepMs: m.stepMs });
    }
    return out;
  }

  /* THE SEAM READER USES THE SHIFT OF THE AXIS. A sidecar row whose stamp and kind are those of a mark sits where
     the axis put that mark. Before a row with no mark, each small host step that came first gives its shift. */
  function _placeOnAxis(row, places, st) {
    var dev = row.deviceStepMs,
      pd = row.phoneDeltaMs;
    if (!places || typeof dev !== 'number' || typeof pd !== 'number') return null;
    var isDev = dev < -MOTION_RESYNC_BOUND_MS || dev - Math.max(0, pd) > MOTION_RESYNC_BOUND_MS;
    for (var j = st.next; j < places.length; j++) {
      var p = places[j];
      if (p.dev !== isDev || Math.abs(p.tMs - row.tMs) > 1) continue;
      st.next = j + 1;
      st.shift = row.tMs - p.axisMs;
      return p;
    }
    var before = row.tMs - Math.max(0, pd);
    while (st.next < places.length && places[st.next].tMs <= before && (places[st.next].dev || places[st.next].stepMs >= -MOTION_RESYNC_BOUND_MS)) {
      st.shift = places[st.next].tMs - places[st.next].axisMs;
      st.next++;
    }
    return null;
  }

  /* A HOST STEP MOVES THE STAMP AND NOT THE AXIS. `relNs` follows the device counter through it.
     `row` holds both steps of its interval. When the device step is sane and the host step is not, the host clock was set, and
     the stamp of this row and of each later row is off the axis by the same amount. `shift` is that
     amount, summed in file order; the position is the stamp less the shift.
     A row whose stamp is before the record can also belong to an earlier stretch of the stream, and
     the stamps cannot tell the two apart. Then the row is moved only when `at_rel_ms`, its device time
     from the start of the stream, agrees. A row with a step missing keeps its stamp.
     At a device step the parser puts the axis back on the host, so the shift ends there. After a backward
     host step it does not: the axis goes on, and the shift stays (`_seamShiftMs`).
     This is the rule for a row that `_placeOnAxis` cannot place. */
  function _accSeamPos(row, shift, startMs) {
    var pos = row.tMs - shift,
      dev = row.deviceStepMs,
      pd = row.phoneDeltaMs;
    if (typeof dev !== 'number' || typeof pd !== 'number') return { pos: pos, shift: shift };
    if (dev < -MOTION_RESYNC_BOUND_MS || dev - Math.max(0, pd) > MOTION_RESYNC_BOUND_MS) {
      // as `_seamShiftMs` does: after a backward host step the axis did not go back to the host
      var after = shift < -MOTION_RESYNC_BOUND_MS || pd < -MOTION_RESYNC_BOUND_MS ? shift + Math.min(0, pd) : 0;
      return { pos: row.tMs - after, shift: after };
    }
    var step = pd - dev,
      moved = pos - step;
    if (Math.abs(step) <= MOTION_RESYNC_BOUND_MS || startMs == null || !isFinite(startMs) || moved < startMs) return { pos: pos, shift: shift };
    if (pos < startMs && !(typeof row.atRelMs === 'number' && Math.abs(row.atRelMs - (moved - startMs)) <= MOTION_RESYNC_BOUND_MS)) return { pos: pos, shift: shift };
    return { pos: moved, shift: shift + step };
  }

  /* PLACES THE SEAMS THE BOX RECORDED ON THIS NODE'S OWN SAMPLE AXIS. Pure and exported, so the
     placement is testable without a synthetic overnight recording. A seam lands on the FIRST ROW AT
     OR AFTER its host stamp, the rule `placeRecordedSeams` (ECGDex) and `placeRecordedPpgSeams`
     (PpgDex) already use, and the axis is `relSecOf` — the one position this node measures anything
     on, so a seam index and an epoch index describe the same instant.

     Three states are counted, never guessed:
       · no axis (no `t0Ms`, no rows) → every row unplaced
       · a non-finite stamp           → that row unplaced
       · a stamp after the last row    → unplaced, NOT clamped to `n - 1`
     The last one is the trap: clamping would refuse the whole record over a seam that lies outside
     it, and an over-refusal reads exactly like a correct one.

     ONE MERGED PASS over the rows rather than a scan per seam — a real night's `_ECGSEAMS.txt`
     carried 178 rows, and a per-row scan over a multi-million-row ACC night is hundreds of millions
     of comparisons. The shared cursor assumes the axis is non-decreasing, which `parseSensorXYZ`
     guarantees (its segment re-anchor keeps `relNs` monotone). A row whose position resolves to
     `null` is stepped over rather than placed on: an unstamped row is not an instant. */
  function placeRecordedAccSeams(recordedSeams, rows, t0Ms, baseMs) {
    var out = { seamIdx: /** @type {number[]} */ ([]), placed: 0, unplaced: 0, beforeStart: 0 };
    if (!Array.isArray(recordedSeams) || !recordedSeams.length) return out;
    var N = rows && rows.length ? rows.length : 0;
    var startSec = null;
    for (var f = 0; f < N && startSec == null; f++) startSec = relSecOf(rows[f], t0Ms, baseMs);
    var startMs = startSec == null ? null : t0Ms + startSec * 1000;
    var stamps = [];
    var st = { shift: 0, next: 0 };
    var places = rows && rows._clockPlaces;
    for (var i = 0; i < recordedSeams.length; i++) {
      var tMs = recordedSeams[i] && recordedSeams[i].tMs;
      if (t0Ms == null || !isFinite(t0Ms) || tMs == null || !isFinite(tMs) || !(N > 0)) {
        out.unplaced++;
        continue;
      }
      /* A SEAM FROM BEFORE THE RECORD IS NOT A SEAM OF THE RECORD (Tern #25055 and #25744, D18). The
         walk below puts each stamp on the first row at or after it, so a stamp from 3 h before the
         file landed on row 0 and refused a good immobile fraction. Such a stamp is unplaced and has
         its own count. A stamp equal to the first row is placed and gives no index: no row is before
         it, so the record is one stretch. */
      var onAxis = _placeOnAxis(recordedSeams[i], places, st);
      if (onAxis) tMs = onAxis.axisMs;
      else {
        var at = _accSeamPos(recordedSeams[i], st.shift, startMs);
        tMs = at.pos;
        st.shift = at.shift;
      }
      if (startMs != null && tMs < startMs) {
        out.unplaced++;
        out.beforeStart++;
        continue;
      }
      if (startMs != null && tMs === startMs) {
        out.placed++;
        continue;
      }
      /* The row itself, when it is known. After a small forward counter step the axis goes back at the next
         device step, and the first row at or after that place is then too early. */
      if (onAxis && onAxis.idx > 0 && onAxis.idx < N) {
        out.seamIdx.push(onAxis.idx);
        out.placed++;
        continue;
      }
      stamps.push(tMs);
    }
    stamps.sort(function (a, b) {
      return a - b;
    });
    var k = 0;
    for (var j = 0; j < stamps.length; j++) {
      while (k < N) {
        var sec = relSecOf(rows[k], t0Ms, baseMs);
        if (sec != null && t0Ms + sec * 1000 >= stamps[j]) break;
        k++;
      }
      if (k >= N) {
        out.unplaced += stamps.length - j;
        break;
      }
      out.seamIdx.push(k);
      out.placed++;
    }
    out.seamIdx.sort(function (a, b) {
      return a - b;
    });
    return out;
  }

  /* The seam channel's state for one stream, in the vocabulary the owner's ruling fixes — the same
     states and the same key names ECGDex and PpgDex publish, so a reader of the folded corpus
     compares three nodes without a translation table:
       · no sidecar at all        → { seams: null,  reason: 'no-seam-sidecar' }   — UNKNOWN, never 0
       · read, rows placed        → { seams: n, examined: m, placed: p, reason: null }
       · read, rows unusable      → { seams: null, placed: 0, reason: 'seam-rows-unplaced' }
       · read, no row at all      → { seams: 0, examined: m, reason: null }       — a MEASURED zero
       · read, rows off the axis   → { seams: n, placed: p, reason: 'seams-unplaced-on-axis' }
       · foreign stream declared   → { seams: null, sidecarStream: s, reason: 'seam-foreign-stream' }
     `seams` counts every row this reader kept, placed or not, because the FILE recorded them either
     way; `placed` is what reached the refusal, and the two differing is itself the finding. `stream`
     is MotionDex's own key: up to four streams arrive and one export block speaks, the discipline
     `clockAxis.stream` already follows, so the state names which stream it describes. */
  /* `deviceAxis` carries the sidecar header's own `device_axis=` token through every state above,
     so a consumer of a seam never has to assume the device column was a clock. 36 of 58 recorded
     seams corpus-wide sit on a stream whose device stamp is a HOST-DRAWN grid, so the dominant case
     is the one a `basis=device-minus-host` line cannot name (residue row
     2026-11-06-the-seam-sidecar-cannot-tell-a-drawn-device-axis-from-a-clock). It is published
     UNCONDITIONALLY, `null` included: a key present only when the header declared an axis cannot
     tell "the sidecar said nothing" from "this reader does not report the axis", which is the very
     confusion the row logs. A drawn axis still carries real discontinuities of the axis this node
     places samples on, so no refusal here changes — the provenance travels BESIDE the count. */
  function _mdSeamState(rows, placed, unplaced, beforeStart, stream) {
    var sc = rows && rows._seamsSidecar;
    if (!sc) return { deviceAxis: null, seams: null, examined: null, placed: null, unplaced: null, unplacedBeforeStart: null, boundMs: null, stream: stream || null, reason: 'no-seam-sidecar' };
    if (sc.placedNone) {
      return {
        seams: null,
        deviceAxis: sc.deviceAxis != null ? sc.deviceAxis : null,
        examined: sc.examined != null ? sc.examined : null,
        placed: 0,
        unplaced: sc.dataRows,
        unplacedBeforeStart: null,
        boundMs: sc.boundMs != null ? sc.boundMs : null,
        stream: stream || null,
        reason: 'seam-rows-unplaced'
      };
    }
    /* A FOREIGN SIDECAR IS NOT A MEASURED ZERO ABOUT THIS STREAM (∅). The arm below publishes
       `seams: sc.rows.length` with `reason: null`, and over a sidecar that declares another stream
       and happens to carry no row that reads as a measured seam-free stream. `examined` would carry
       the OTHER stream's interval count beside it, which is the same absence-as-value one level up.
       `sidecarStream` names what the file said it was, so a reader sees the reason rather than
       inferring it from a count it cannot attribute.

       `=== false` RATHER THAN `!`: the frame road hands an already-parsed sidecar object across, and
       an object a previous build produced carries no `streamKnown` key at all. An absent key is not
       a foreign stream, so it keeps today's reading (∅ — absence is not a value). */
    if (sc.streamKnown === false) {
      return {
        seams: null,
        deviceAxis: sc.deviceAxis != null ? sc.deviceAxis : null,
        examined: null,
        placed: 0,
        unplaced: 0,
        unplacedBeforeStart: null,
        boundMs: sc.boundMs != null ? sc.boundMs : null,
        stream: stream || null,
        sidecarStream: sc.stream || null,
        reason: 'seam-foreign-stream'
      };
    }
    return {
      seams: sc.rows.length,
      deviceAxis: sc.deviceAxis != null ? sc.deviceAxis : null,
      examined: sc.examined != null ? sc.examined : null,
      placed: placed,
      unplaced: unplaced,
      // the part of `unplaced` that is from before the first row (D18), under the name of PpgDex
      unplacedBeforeStart: beforeStart,
      boundMs: sc.boundMs != null ? sc.boundMs : null,
      stream: stream || null,
      /* A ROW THAT REACHED NO SAMPLE IS NOT A SEAM THAT REFUSED ANYTHING, and `reason: null` beside a
         non-zero `seams` would read as "the refusal ran". Named rather than left to `placed`, because
         a consumer that reads the count and not the pair is the whole failure mode here. */
      reason: unplaced > 0 ? 'seams-unplaced-on-axis' : null
    };
  }

  /* ── THE HEADBAND'S MOTION STREAM — `<base>_MOTION.txt` ─────────────────────────────────────────
     MUSE-ATHENA-PROTOCOL §2.6, brief item 4, unit `musemotion`. #6194 started writing this stream:
     the DECODED six-channel stream that sits beside the immutable raw frame file, so a consumer
     reads motion without a tokeniser. Until now nothing on this side read it.

     WIRE ORDER, AND NO AXIS NAME. The writer's columns are `motion 1 [raw]` … `motion 6 [raw]`
     because brief §4 holds "units and scales of every field" OPEN: §2.6 measured the first three
     values as an accelerometer on ONE record of ONE capture, and nothing has said which of them is
     x, y or z. This reader keeps that silence. It returns the channels as an ARRAY in the file's own
     order and quotes the file's own labels; it invents no axis. A name minted here would travel into
     every consumer and outlive the measurement that never justified it.

     RAW COUNTS, NEVER g. `MUSE_MOTION_COUNTS_PER_G` is a CHECK constant on the first
     `MUSE_MOTION_ACCEL_FIELDS` channels and nothing else, exactly as `muse_athena.accel_norm_g` uses
     it on the box. It divides no sample. §4 wants a second capture before this node leans on §2's
     scale, so the rows stay in counts and the scale stays a citation.

     ∅ AN EMPTY COLUMN IS `null`. The writer leaves a column EMPTY for a sample too short to fill it
     (`writers.write_muse_motion`), because 0 is a legal accelerometer reading and can never stand in
     for a field the decoder did not produce. A reader that wrote 0 here would manufacture a
     measurement. A reader that dropped the ROW would turn an absence of VALUE into an absence of
     TIME. So the row stays, the channel reads `null`, and the blank count is published. */
  var MUSE_MOTION_CHANNELS = 6; // `muse_athena.MOTION_LABELS`: a column count, never an axis set
  var MUSE_MOTION_ACCEL_FIELDS = 3; // §2.6: the first three of the six measured as an accelerometer
  /* §2.6 measured this on ONE record of ONE capture and §4 holds the scales open, so it is the
     gravity CHECK's divisor and never a scale applied to a sample. `muse_athena.py`
     MOTION_ACCEL_COUNTS_PER_G carries the same number under the same restriction. */
  var MUSE_MOTION_COUNTS_PER_G = 16384;
  var MUSE_MOTION_GRAVITY_TOL_G = 0.02; // §2.6: the norm sat within 2 % of 1 g on the tested record
  var MUSE_MOTION_STREAM = 'musemotion'; // the writer's stream key (`writers.COUNTER_GAP_STREAMS`)

  /* ── THE MOTION GAP SIDECAR — `<base>_MOTIONRUNS.txt`, the COUNTER-GAP rule ────────────────────
     The writer builds a `_CounterGapSidecar` for `musemotion` (`writers.COUNTER_GAP_STREAMS`) whose
     basis is `record-index`, not the raw stream's packet counter (`writers.COUNTER_GAP_BASIS`). It
     shares the `_RunSidecar` FILE SHAPE and nothing else: no hold-run detector stands behind it, so
     there is no `class=` in it and this reader asks for none.

     ⚠️ THE COLUMNS CARRY THE COUNTER RULE'S MEANING, NOT THE HOLD RULE'S. The file states it in its
     own header line: `value` is the PREVIOUS index, `first_index` is THIS index, `n_samples` counts
     the records the step SKIPPED, and `dur_ms` is the host time between the two frames. So this
     reader REFUSES a file whose `rule=` is anything else. `parseAccRuns` reads the same column names
     as hold-run lengths, and borrowing it here would report run lengths where this file reports
     skipped records — the one failure mode that produces plausible numbers.

     ∅ A STEP IS A GAP WITH `null`, NEVER A ZERO. An absent `n_samples` means the file did not say
     how many records it lost, never that it lost none. The span stays a gap and its size is
     `null`. */
  function parseMuseMotionRuns(text) {
    /* ∅ A PRESENT, EMPTY SIDECAR IS NOT AN ABSENT ONE (owner-deputy ruling 2026-11-26, board #9027).
       The writer stamps `# stream=… rule=…` the moment it opens the file, into a 64 KB buffer, so a
       capture that stopped before the first flush leaves exactly 0 bytes. ABSENT answers `null`;
       EMPTY answers a NAMED refusal. */
    if (typeof text !== 'string') return null;
    if (!text.trim()) return { err: 'sidecar-empty' };
    var lines = text.split(/\r?\n/);
    var out = {
      stream: null,
      rule: null,
      basis: null,
      modulus: null,
      gaps: [],
      /* Rows the file wrote that this reader could not place in time. Carried so a consumer can tell
         "no gap was recorded" from "nobody could read the gaps that were". */
      unplaced: 0,
      gravity: null,
      reason: null
    };
    var cols = null;
    for (var li = 0; li < lines.length; li++) {
      var t = lines[li].trim();
      if (!t) continue;
      if (t.charAt(0) === '#') {
        if (/\bstream=/.test(t) && out.stream === null) {
          out.stream = (/\bstream=([^\s]+)/.exec(t) || [])[1] || null;
          out.rule = (/\brule=([^\s]+)/.exec(t) || [])[1] || null;
          out.basis = (/\bbasis=([^\s]+)/.exec(t) || [])[1] || null;
          var mod = (/\bmodulus=([0-9]+)/.exec(t) || [])[1];
          out.modulus = mod == null ? null : Number(mod);
        } else if (/\bmotion-gravity\b/.test(t)) {
          out.gravity = parseMuseMotionGravityNote(t);
        }
        continue;
      }
      if (cols === null && /Phone timestamp/i.test(t)) {
        cols = {};
        var hs = t.split(';');
        for (var hi = 0; hi < hs.length; hi++) cols[hs[hi].trim().toLowerCase()] = hi;
        continue;
      }
      if (cols === null) continue; // a data row before the header is a row this reader cannot key
      var p = t.split(';');
      var atMs = _museCell(p, cols['phone timestamp']);
      var stamp = atMs === null ? null : parseTimestamp(atMs);
      var durRaw = _museNum(p, cols['dur_ms']);
      var skipped = _museNum(p, cols['n_samples']);
      if (!stamp || stamp.tMs == null) {
        out.unplaced++;
        continue;
      }
      /* The row stamps the SECOND frame of the step, and `dur_ms` is the host time back to the first,
         so the gap OPENS at `tMs - dur_ms`. With no `dur_ms` the span collapses to the instant the
         step was noticed: a gap at a known time of unknown width, which is what the file said. */
      var t0 = durRaw === null ? stamp.tMs : stamp.tMs - durRaw;
      out.gaps.push({
        t0Ms: t0,
        t1Ms: stamp.tMs,
        /* ∅ `null`, never 0: an absent column means the file did not count the absent records. */
        absentRecords: skipped,
        durMs: durRaw,
        prevIndex: _museNum(p, cols['value']),
        index: _museNum(p, cols['first_index'])
      });
    }
    if (out.stream !== null && out.stream !== MUSE_MOTION_STREAM) {
      out.reason = 'runs-foreign-stream';
      out.gaps = [];
    } else if (out.rule !== null && out.rule !== 'counter-gap') {
      /* Named rather than parsed anyway: the `stuck` rule writes run LENGTHS into `n_samples`, so
         reading this file as gaps would publish confident wrong numbers (§∅, and the ACCRUNS note
         above on verdicts that are not comparable across writer generations). */
      out.reason = 'runs-foreign-rule';
      out.gaps = [];
    }
    return out;
  }

  /* The writer's one-off `# motion-gravity …` note (`writers.write_muse_motion`). It says what the
     FIRST sample's first field triple measured, at one instant, and §2.6 is its whole basis.

     ⚠️ A DIAGNOSTIC, AND NEVER A GATE. A headband in motion reads a norm far from 1 g, and that is a
     true reading of a moving body, not a bad channel. So this value gates nothing here and nothing
     downstream: it is published beside the rows and the consumer is told its scope. */
  function parseMuseMotionGravityNote(t) {
    var at = (/\bat=([^\s]+)/.exec(t) || [])[1] || null;
    var stamp = at === null ? null : parseTimestamp(at);
    var norm = (/\bnorm_g=([^\s]*)/.exec(t) || [])[1];
    var within = (/\bwithin_tol=([^\s]*)/.exec(t) || [])[1];
    var tol = (/\btol_g=([^\s]*)/.exec(t) || [])[1];
    var cpg = (/\bcounts_per_g=([^\s]*)/.exec(t) || [])[1];
    return {
      atMs: stamp && stamp.tMs != null ? stamp.tMs : null,
      fields: (/\bfields=([^\s]+)/.exec(t) || [])[1] || null,
      /* ∅ The writer prints an EMPTY value for a first sample too short to hold the triple, so an
         empty field is "not measured" and reads `null`. A 0.0 norm is a legal reading (free fall),
         and `within_tol` false is a legal answer, so neither may stand in for the absence. */
      normG: norm == null || norm === '' ? null : Number(norm),
      withinTol: within == null || within === '' ? null : within === '1',
      tolG: tol == null || tol === '' ? null : Number(tol),
      countsPerG: cpg == null || cpg === '' ? null : Number(cpg),
      scope: (/\bscope=([^\s]+)/.exec(t) || [])[1] || null,
      basis: (/\bbasis=([^\s]+)/.exec(t) || [])[1] || null
    };
  }

  function _museCell(p, i) {
    if (i == null || i < 0 || i >= p.length) return null;
    var s = String(p[i]).trim();
    return s === '' ? null : s;
  }
  function _museNum(p, i) {
    var s = _museCell(p, i);
    if (s === null) return null; // ∅ an empty column is absence, never 0
    var n = Number(s);
    return isFinite(n) ? n : null;
  }

  /* ── `parseMuseMotion(text, opts)` → the decoded rows, in the file's own channel order ──────────
     `opts.runsText` is the matching `<base>_MOTIONRUNS.txt` when the drop carried one: LAST and
     optional, so a stream with no sidecar parses exactly as before it existed.

     Each row: `{ tMs, devNs, v }`. `tMs` is the host `Phone timestamp` on the Clock Contract's
     floating wall-clock ms, through `DexClock.parseTimestamp` and nothing else. `devNs` is the
     device `sensor timestamp [ns]` column. `v` is the channel array, `MUSE_MOTION_CHANNELS` long,
     `null` in every position the sample did not fill.

     BOTH CLOCKS ON EVERY ROW (§🔒.7, brief item 4). The writer records a host stamp and a device
     tick per row, and this reader keeps the pair: `devNs` is never folded into `tMs`, and `tMs` is
     never recomputed from `devNs`. The two stay separable because only then can a later unit ask the
     axis question at all.

     ⚠️ THE RATE CORRECTION IS NOT APPLIED HERE, AND NOT HAND-ROLLED EITHER. §🔒.7 says a node calls
     `DexClock.hostAxis` and consumes `correctionAt()`; it also says to ask FIRST whether there is a
     second clock, by reading `independent`. This reader does the asking and publishes the answer as
     `_hostAxis`, and it applies nothing — there is no position in this node that reads a Muse motion
     sample yet, so there is nothing to correct and no `fs` to divide. The next unit to place these
     rows consumes `_hostAxis.correctionAt`; it must not build a second axis. */
  function parseMuseMotion(text, opts) {
    var lines = String(text || '').split(/\r?\n/);
    var out = [];
    var iPhone = 0,
      iNs = 1,
      chan = null,
      names = null;
    var nBlankCells = 0,
      nNoHostStamp = 0,
      nAxisAbsent = 0,
      nNoDeviceClock = 0,
      nUnparsed = 0;
    var anchors = [];
    for (var li = 0; li < lines.length; li++) {
      var t = lines[li].trim();
      if (!t) continue;
      if (t.charAt(0) === '#') continue; // the writer puts no comment in the data file; a copy may
      if (chan === null && /Phone timestamp/i.test(t)) {
        /* THE HEADER DECIDES THE ORDER, and the file's own labels are carried verbatim. Quoting a
           label is not naming an axis: `motion 3 [raw]` says only which column the device filled
           third, which is exactly what §4 leaves open. */
        var hs = t.split(';');
        chan = [];
        names = [];
        for (var hi = 0; hi < hs.length; hi++) {
          var h = hs[hi].trim();
          if (/^phone timestamp$/i.test(h)) iPhone = hi;
          else if (/^sensor timestamp \[ns\]$/i.test(h)) iNs = hi;
          else if (/^motion \d+ \[raw\]$/i.test(h)) {
            chan.push(hi);
            names.push(h);
          }
        }
        continue;
      }
      var p = t.split(';');
      /* A HEADERLESS FRAGMENT still parses, on the writer's fixed layout: both clocks, then the
         channels in wire order. Assumed only when no header was seen, never used to override one. */
      var c = chan;
      if (c === null || !c.length) {
        c = [];
        for (var k = 0; k < MUSE_MOTION_CHANNELS; k++) c.push(2 + k);
      }
      var stamp = parseTimestamp(_museCell(p, iPhone) || '');
      var tMs = stamp && stamp.tMs != null ? stamp.tMs : null;
      var devNs = _museNum(p, iNs);
      var v = [];
      var anyValue = false;
      for (var ci = 0; ci < c.length; ci++) {
        var cell = _museCell(p, c[ci]);
        if (cell === null) {
          /* ∅ The writer's own absence, carried as absence. 0 is a legal reading of an accelerometer
             at rest on an axis, so it can never mark the field the decoder did not produce. */
          v.push(null);
          nBlankCells++;
          continue;
        }
        var n = Number(cell);
        if (!isFinite(n)) {
          v.push(null);
          nBlankCells++;
          continue;
        }
        v.push(n);
        anyValue = true;
      }
      /* A row with no stamp AND no value carries nothing: a stray header, a torn tail, a blank
         record. Counted, so "no such row" and "nobody counted" stay apart. */
      if (tMs === null && !anyValue) {
        nUnparsed++;
        continue;
      }
      if (tMs === null) nNoHostStamp++;
      if (devNs === null) nNoDeviceClock++;
      if (out.length % MOTION_AXIS_EVERY === 0) {
        // Both clocks from the SAME row — §🔒.7 refuses a pair assembled from two.
        if (tMs !== null && devNs !== null) anchors.push({ devMs: devNs / 1e6, hostMs: tMs });
        else nAxisAbsent++; // HA-1: a stride row with an absent clock never reaches the spine
      }
      out.push({ tMs: tMs, devNs: devNs, v: v });
    }
    out._channels = names && names.length ? names.length : MUSE_MOTION_CHANNELS;
    out._channelNames = names && names.length ? names : null; // the FILE's labels, or none claimed
    out._blankCells = nBlankCells; // unconditional: a reader must tell 0 blanks from nobody counting
    out._noHostStamp = nNoHostStamp;
    out._noDeviceClock = nNoDeviceClock;
    out._unparsedDropped = nUnparsed;
    out._countsPerG = MUSE_MOTION_COUNTS_PER_G; // §2.6, a citation beside the rows; it scales nothing
    out._accelFields = MUSE_MOTION_ACCEL_FIELDS;
    out._gravityTolG = MUSE_MOTION_GRAVITY_TOL_G;
    /* §🔒.7 — ASK whether a second clock exists, publish the answer, apply nothing (see above).
       `hostAxis` refuses below three anchors on its own and reports its own reason, so a short file
       reaches a NAMED refusal rather than a fabricated axis. */
    out._hostAxis =
      anchors.length >= 3
        ? DexClock.hostAxis(anchors, {})
        : {
            ok: false,
            n: anchors.length,
            applied: false,
            timingSource: 'device-only',
            reason: 'under 3 rows carried both clocks — too few anchors to ask the axis question (§🔒.7)'
          };
    // HA-1: the spine counted 0 absent anchors because none reached it; the count is this parser's.
    out._hostAxis.nAnchorsAbsent = nAxisAbsent;
    var runs = parseMuseMotionRuns(opts && opts.runsText);
    if (runs && runs.err) {
      out._runsSidecarReason =
        'motion gap sidecar present and empty (' +
        runs.err +
        ') — the header is stamped on open, so 0 bytes is a capture that stopped before the first flush: the gap record is ABSENT, never zero gaps';
    } else if (runs) {
      out._runsSidecar = runs;
      /* ∅ The gravity note rides the sidecar, so it reaches a consumer only when the file carried
         one. Absent sidecar, absent reading — never a default. */
      if (runs.gravity) out._gravity = runs.gravity;
      if (runs.reason) out._runsSidecarReason = runs.reason;
      else if (runs.gaps.length) out._gapSpans = runs.gaps;
    }
    return out;
  }

  /* THE DEVICE COUNTER AGAINST THE HOST, ROW BY ROW. The resync test in `parseSensorXYZ` reads one row
     pair, so a counter that stands still while rows arrive never trips it: each pair disagrees by
     milliseconds. The night then came out short, and every row of the lost stretch fell into one epoch.
     `step` takes each row that carries both clocks, and `lostMs` is the host time the counter did not
     count. One row pair that disagrees past the resync bound is a step of a clock and not a loss, so it
     ends the block and adds nothing. A counter that stood still across a gap with no rows reads as such
     a step, and this watch does not see it. */
  function _mdCounterWatch() {
    var h0 = null,
      v0 = 0,
      h = 0,
      v = 0,
      lost = 0;
    function close() {
      var host = h - h0,
        gap = host - (v - v0);
      if (Math.abs(gap) > MOTION_COUNTER_RATE_FRAC * Math.abs(host)) lost += gap;
    }
    return {
      step: function (devMs, hostMs) {
        if (h0 !== null) {
          if (Math.abs(hostMs - h - (devMs - v)) > MOTION_RESYNC_BOUND_MS) {
            close();
            h0 = null;
          } else if (hostMs - h0 >= MOTION_COUNTER_BLOCK_MS) {
            close();
            h0 = h;
            v0 = v;
          }
        }
        if (h0 === null) {
          h0 = hostMs;
          v0 = devMs;
        }
        h = hostMs;
        v = devMs;
      },
      lostMs: function () {
        if (h0 !== null) close();
        h0 = null;
        return lost;
      }
    };
  }

  function parseSensorXYZ(text, opts) {
    var lines = String(text || '').split(/\r?\n/);
    var out = [];
    var ns0 = null;
    var prevNsB = null,
      prevRowTMs = null,
      firstRowTMs = null;
    // the CURRENT clock segment: null until a resync starts a new one (see the re-anchor below)
    var segNs0 = null,
      segBaseNs = 0,
      hostBackMs = 0, // how far the host stamps went back, see `_seamShiftMs`
      prevRelNs = NaN;
    var clockMarks = [];
    var resyncs = [];
    var watch = _mdCounterWatch();
    var headerKind = null;
    var cols = null;
    var tailCols = xyzColsPinnedFromPrefix(lines);
    var nImplausible = 0;
    var nUnmapped = 0;
    var nShort = 0,
      nBlankX = 0,
      axisRefusal = null;
    for (var li = 0; li < lines.length; li++) {
      var t = lines[li].trim();
      if (!t) continue;
      if (headerKind === null && /timestamp/i.test(t)) {
        headerKind = streamKindFromHeader(t);
        cols = xyzColsFromHeader(t) || cols;
        if (!cols && xyzAxesNamed(t) > 0) axisRefusal = 'missing-axis';
        continue;
      }
      var p = t.split(';');
      if (p.length < 5) {
        nShort++;
        continue;
      }
      var c = axisRefusal ? null : cols || tailCols;
      if (!c) {
        nUnmapped++;
        continue;
      }
      var x = parseFloat(p[c.x]);
      if (!isFinite(x)) {
        if (!/timestamp/i.test(t)) nBlankX++; // a stray header row is not a dropped sample
        continue;
      }
      var y = parseFloat(p[c.y]),
        z = parseFloat(p[c.z]);
      /* PHYSICAL PLAUSIBILITY (DEEP-AUDIT-III §4.3). Only X was finite-checked and NOTHING was
         range-checked, so a real capture-host Verity file carrying 136 corrupt samples up to
         1.6e38 mg (~1.6e35 g) was ingested verbatim: `movementIndex` rendered 1.03e34 and
         `Effort amplitude` 5.02e32, while `motionSQI`'s only guard — a clipFrac FRACTION test —
         cannot fire on 0.13 % of rows, so Signal quality still read 0.96 with no flags. The
         plausible-but-wrong sibling on the same card is worse than the absurd one: `Immobile time`
         read 20 % for a night that is 96 % immobile, because one saturated sample dominates every
         epoch's activity count.
         DROP AND COUNT — the PpgDex precedent — never clamp: a clamped sample is a fabricated
         reading at the bound, which is the class this suite fears most. The count is published so
         a corrupt stream is visible rather than merely absent. */
      if (!isFinite(y) || !isFinite(z) || !xyzPlausible(x, y, z, headerKind)) {
        nImplausible++;
        continue;
      }
      var ts = parseTimestamp(p[c.phone >= 0 ? c.phone : 0]);
      var hostBack = ts && ts.tMs != null && prevRowTMs != null ? ts.tMs - prevRowTMs : 0;
      if (ts && hostBack < -MOTION_HOST_BACK_MS) {
        hostBackMs += hostBack;
        _markClock(clockMarks, out.length, ts.tMs, false, hostBack);
      }
      var relNs = NaN;
      /* §∅ — A HEADER THAT NAMED NO COUNTER HAS NO COUNTER. `xyzColsFromHeader` answers `ns: -1`
         when the header carried no `sensor timestamp` column, and this read used to fall back to
         COLUMN 1 regardless — on a header naming `X;Y;Z` beside a bare `timestamp`, that is the X
         AXIS. Measured on a 1 h, 26 Hz stream (93,600 rows): column 1 read as a nanosecond counter
         moved `relNs` by 3e-9 s across the whole file, so `compute()` published `durSec: 0` and ONE
         epoch where the documented header publishes 3600 s and 120 epochs. Nothing threw — every
         value stayed finite, which is why no finite guard could see it.
         THE HEADERLESS TAIL MAP (`xyzColsByTail`, pinned once by `xyzColsPinnedFromPrefix`) sets
         `ns: 1` on purpose and keeps today's bytes: that is a fact about a file with no header, not
         a stand-in for one. A header that named no counter leaves `relNs` ABSENT, and `relSecOf`
         then reads the host stamp — the only clock the file ever carried. */
      if (c.ns >= 0) {
        try {
          var b = BigInt(p[c.ns].trim());
          if (ns0 === null) ns0 = b;
          /* ── MID-FILE CLOCK RESYNC on the DEVICE counter (DEEP-AUDIT-VI FOLLOWUPS §1.1) ────────────
             The H10 boots on its 2019-01-01 firmware epoch and adopts real time when a sync lands. When
             that happens MID-FILE the sensor-ns column steps by the whole epoch difference while the
             phone column advances seconds — and `relSecOf` PREFERS this counter, so every duration and
             every epoch grid downstream rides the step. Measured on the real 2026-08-27 file: the
             counter jumps +241,586,764 s at row 470 while the phone advances 85.8 s, and MotionDex
             published `recording.durSec` 241,589,697 — **7.66 years for a 50-minute recording** — with
             a declared window ending 2034-04-22, which is the window the Integrator's gap-aware overlap
             tests against. It does NOT crash: it returns a plausible-looking summary in 1.9 s, which is
             why nothing caught it. This is the ACC sibling of the ECGDex defect F1 fixed in the same
             corpus nights, and it is fixed here with F1's discriminator, deliberately identical.
             THE DISCRIMINATOR IS PHYSICAL: through a real BLE dropout BOTH clocks keep ticking, so the
             device delta ≈ the phone delta; only a clock step makes them disagree. Census over the whole
             corpus (1278 ACC files): 137 files' worst step is a real dropout — left untouched, because
             the counter is RIGHT about those — and exactly 3 are resyncs, the same three nights F1
             found on the ECG side. 0 seams had unparseable stamps.
             An over-24h step whose seam stamps do NOT parse still re-anchors, with `phoneDeltaMs: null`
             and no fabricated duration (§2.6): an unmeasured gap stays visibly unmeasured. */
          if (prevNsB !== null) {
            var devDeltaMs = Number(b - prevNsB) / 1e6;
            var hostDeltaMs = ts && ts.tMs != null && prevRowTMs != null ? ts.tMs - prevRowTMs : null;
            /* THE SAME STEP, BACKWARDS. A counter that resets to its boot epoch lands before its own first
               row, and every later row then sat at a negative position that each epoch loop skips. Rows
               that arrived out of order move BOTH clocks back, so the host delta tells the two apart. */
            var steppedBack = devDeltaMs < -MOTION_RESYNC_BOUND_MS && (hostDeltaMs == null || hostDeltaMs - devDeltaMs > MOTION_RESYNC_BOUND_MS);
            if (steppedBack || devDeltaMs > MOTION_RESYNC_BOUND_MS) {
              var phoneDeltaMs = hostDeltaMs == null ? null : Math.max(0, hostDeltaMs);
              if (steppedBack || (phoneDeltaMs != null ? devDeltaMs - phoneDeltaMs > MOTION_RESYNC_BOUND_MS : devDeltaMs > MOTION_GAP_CEIL_MS)) {
                /* RE-ANCHOR ON THE HOST, NOT BY SUBTRACTING THE STEP — ONE DEVICE CLOCK PER AXIS.
                   Imposing the phone delta alone would make the axis continuous but would carry the
                   PRE-SYNC segment's error forward as a constant, because the counter before the sync
                   is a different oscillator state, not merely a shifted one. Measured on 2026-08-27:
                   the host−device residual walks 1.449 s across the 10.6 s BEFORE the seam (136,064
                   ppm — the ACC sibling of the +1508 ms/9.5 s F1 measured on the same night's ECG) and
                   then holds FLAT for the remaining 2930 s. Re-anchoring the new segment to the seam
                   row's own host offset leaves that error confined to the 469 pre-seam rows (0.3 % of
                   the file) instead of offsetting all 148,860.
                   The post-seam segment then rides its own counter, which is the clock the rest of the
                   night is actually on. */
                /* BLIND SEAM: when the seam's own stamp does not parse there is no host offset to
                   anchor on, and `Number(b - ns0)` would re-admit the very step being removed (caught
                   by the blind-seam leg — it published a 241,586,834 s span). The honest anchor is the
                   PREVIOUS row's position: an unmeasured gap contributes nothing rather than a
                   fabricated duration (§2.6), which is exactly what F1 does on the ECG side — the
                   resync is recorded with `phoneDeltaMs: null` and NO gap entry. */
                if (firstRowTMs != null && ts && ts.tMs != null) {
                  if (prevRowTMs != null && isFinite(prevRelNs)) hostBackMs = _seamShiftMs(ts.tMs - firstRowTMs, prevRowTMs - firstRowTMs, prevRelNs / 1e6, hostBackMs);
                  _markClock(clockMarks, out.length, ts.tMs, true, devDeltaMs);
                }
                segBaseNs = firstRowTMs != null && ts && ts.tMs != null ? (ts.tMs - firstRowTMs - hostBackMs) * 1e6 : isFinite(prevRelNs) ? prevRelNs : Number(b - ns0);
                segNs0 = b;
                resyncs.push({ idx: out.length, deviceStepMs: Math.round(devDeltaMs), phoneDeltaMs: phoneDeltaMs == null ? null : Math.round(phoneDeltaMs) });
              }
            }
          }
          prevNsB = b;
          if (ts && ts.tMs != null) watch.step(Number(b - ns0) / 1e6, ts.tMs);
          relNs = segNs0 === null ? Number(b - ns0) : segBaseNs + Number(b - segNs0);
          prevRelNs = relNs;
        } catch {}
      }
      if (ts && ts.tMs != null) {
        if (firstRowTMs === null) firstRowTMs = ts.tMs;
        prevRowTMs = ts.tMs;
      }
      out.push({ relNs: relNs, tMs: ts ? ts.tMs : null, x: x, y: y, z: z });
    }
    out._implausibleDropped = nImplausible;
    /* Unconditional, like `_nonFiniteDropped`: a reader must tell "every row had a column map" from
       "nobody counted". A row counted here reached the parser with no usable column map at all. */
    out._unmappedDropped = nUnmapped;
    out._unmappedReason = nUnmapped ? axisRefusal || 'no-column-map' : null;
    out._shortDropped = nShort;
    out._blankXDropped = nBlankX;
    /* Present only when it happened, so every clean stream keeps today's bytes (§1.1). Each entry:
       { idx, deviceStepMs, phoneDeltaMs (null when the seam stamps did not parse) }. */
    if (resyncs.length) out._clockResyncs = resyncs;
    /* Present only past the bound, on the same footing. Every reader of a span or an epoch grid asks
       `_counterLost` and refuses by name (owner ruling 2026-09-17: a discontinuity refuses). The host
       stamps do not take over: they arrive in packets, so a rate read off them would be wrong. */
    var lostMs = Math.round(watch.lostMs());
    if (lostMs > MOTION_RESYNC_BOUND_MS) out._counterLoss = { lostMs: lostMs, boundMs: MOTION_RESYNC_BOUND_MS };
    /* The device counter is disciplined by the host column HERE, before any consumer reads `relNs`
       (`relSecOf` is the only position in this node and it reads nothing else). See
       `_mdHostDiscipline` for what is consumed and what is refused. */
    _mdHostDiscipline(out, resyncs);
    if (clockMarks.length)
      out._clockPlaces = _clockPlaces(clockMarks, firstRowTMs, function (i) {
        return out[i] ? out[i].relNs / 1e6 : null;
      });
    /* Same idiom as the seam list: hung on the row array, so no consumer signature changes and a
       stream without a sidecar keeps today's bytes exactly. */
    var _runs = parseAccRuns(opts && opts.runsText);
    /* ∅ A PRESENT, EMPTY sidecar names its own absence (ruling 2026-11-26), and the key rides that
       road alone, so a stream paired with a sidecar, and one paired with none, keep today's bytes. */
    if (_runs && _runs.err) {
      out._runsSidecarReason =
        'run sidecar present and empty (' + _runs.err + ') — the header is stamped on open, so 0 bytes is a capture that stopped before the first flush: validity ABSENT, never zero runs';
    } else if (_runs) {
      out._runsSidecar = _runs;
      if (_runs.spans.length) out._blankSpans = _runs.spans;
    }
    /* …and the CLOCK-SEAM sidecar on the same footing (SEAM-SIDECAR-CONSUMPTION §4). `opts.seamsText`
       is the `…_ACCSEAMS.txt` companion's bytes when the drop or the pairing carried one; absent it
       `attachAccSeams` hangs nothing and this stream's bytes do not move. */
    attachAccSeams(out, opts && opts.seamsText);
    out._kind = headerKind ? headerKind.kind : null;
    out._unit = headerKind ? headerKind.unit : null;
    /* §2.2 — cross-examine the declared unit against gravity. The oracle REPORTS; it never rescales,
       because silently replacing a declared unit with a guessed one is the fabrication this suite
       exists to prevent. When the header declared nothing, its inference becomes the unit (an honest
       inference beats a silent default); when the header did declare something and they disagree,
       the declaration stands and `_unitSuspect` records the disagreement. */
    if (out._kind === 'acc') {
      var inferred = inferAccUnit(out);
      out._unitInferred = inferred;
      if (out._unit == null) out._unit = inferred;
      else if (inferred && inferred !== out._unit) out._unitSuspect = { declared: out._unit, inferred: inferred };
    }
    // DEEP-AUDIT-II §7.9 — normalize a Gauss magnetometer stream to SI µT at the parse boundary (1 G = 100 µT,
    // CLAUDE.md §📏) so a `[G]` file is an honest µT mag stream and can never be read as gravity-g downstream.
    if (out._kind === 'mag' && out._unit === 'G') {
      for (var gi = 0; gi < out.length; gi++) {
        out[gi].x *= 100;
        out[gi].y *= 100;
        out[gi].z *= 100;
      }
      out._unit = 'µT';
    }
    return out;
  }

  /* ── THE HOST-DISCIPLINED AXIS — Clock Contract §7 (DEVICE-TIME-HANDLING-2026-10-29 U4) ─────────
     Every Polar-Sensor-Logger and capture-host ACC row carries TWO clocks: `Phone timestamp` (host)
     and `sensor timestamp [ns]` (device). MotionDex read only the second. It DETECTED a step in it
     (`_clockResyncs` above) and corrected nothing, so every position this node publishes — `relSecOf`
     divides `relNs` by 1e9 and consults nothing else — rode the device crystal for the whole night.

     WHAT THIS CONSUMES, AND WHY IT IS `correctionAt` AND NOT `ppm`. §7 hands a node two different
     things: a RATE (`ppm`) and an INTERPOLATION (`correctionAt`). ECGDex spends both, because it owns
     an `fs` that a rate can divide, and it gates the rate behind a 2400 s span baseline
     (`ECG_AXIS_MIN_SPAN_MS`) because a rate measured over a short fragment is amplified across the
     whole file. MotionDex owns NO `fs` — there is no sampling rate anywhere in its positions, only
     `relNs` per row — so only the interpolation applies, and §7 covers it in its own words: "No span
     gate here (it interpolates)". ecgdex-dsp.js:5498 states the same reading beside `_ecgCorrAt`:
     linear between anchors and FLAT outside them, so a short file receives a small bounded
     correction instead of an amplified one.

     THE GATES, PRE-STATED (§🧾) — each read off the axis, none derived from the data it judges:
       · `ok:false`           keep the device axis and publish the refusal's own reason (§7).
       · `independent:false`  the host column is the device column rounded (residual spread
                              <= 2 ms): it carries nothing the device column did not already have, so
                              "correcting" by it is arithmetic on one clock wearing two names.
       · under 3 post-resync anchors — `hostAxis` refuses on its own and the refusal is published.
     A DRAWN device axis is deliberately NOT a gate: ECGDex relabels rather than refuses (residue
     2026-09-05-drawn-remedy-is-relabel-not-refuse) and `timingBlock` reads `deviceDrawn` off the axis
     to label the source `host`. Refusing there would leave every sample on an axis already measured
     to be fabricated, which is strictly worse than placing it on the host timeline.

     CENSUS BEFORE WIRING — every real ACC file in the corpus (1694 files, 2026-10-30, 0 read
     errors), read at this anchor cadence and through exactly these gates:
       · the axis holds on 1692. Two files refuse on the implausible-rate bound (358161 and 488383
         ppm): those two columns are not a host and a device, and both keep the device axis.
       · `independent` is TRUE on 1593 and false on 99 — the 99 being phone-tree captures whose host
         column is the device stamp rounded. So the correction applies to 1593 of 1694 (94 %), and
         the remaining 101 keep the device axis with a reason attached.
       · `deviceDrawn` is false on all 1692: the ACC counter is a real oscillator, unlike the
         O2Ring's.
       · 6 files carry a resync, and the post-resync split drops 1983 anchors across them. The split
         is owed, and it is not vacuous.
       · anchors per file: min 36, p05 46, median 387 — the >=3 floor never binds at this cadence.
     WHAT IT MOVES. The largest correction across a file's anchor span is 135.1 ms at the median,
     585.8 ms at p90, 37.2 s at the maximum. Files UNDER ECGDex's 2400 s span baseline move LESS
     (p50 107.9 ms, p99 975.2 ms) than longer ones (p50 344.7 ms, p99 29.3 s) — which is the
     boundedness the interpolation promises, and the reason a borrowed span gate here would refuse
     1254 short files (74 % of the corpus) to guard against a risk that only the rate path carries.

     ONE DEVICE CLOCK PER AXIS (§7). A resync is a CHANGE of clock, not a shift of one, so anchors
     before the LAST resync describe a different oscillator state: they are dropped and COUNTED
     (`anchorsDroppedPreResync`), exactly as ecgdex-dsp.js:5325 does. The seam's own host-device
     offset is surfaced on `clockResyncs[].hostOffsetMs`, so the dropped segment stays visible rather
     than merely absent, and the pre-seam rows keep the first post-seam anchor's flat correction —
     which is what "FLAT outside the anchors" already means at the low end. */
  function _mdHostDiscipline(rows, resyncs) {
    var base = null;
    for (var b = 0; b < rows.length; b++) {
      if (rows[b].tMs != null) {
        base = rows[b].tMs;
        break;
      }
    }
    /* §∅ — a stream whose rows carry no host stamp was never disciplined. That is an absence with a
       name, never a zero correction silently applied. */
    if (base == null) {
      rows._hostAxis = {
        ok: false,
        n: 0,
        applied: false,
        timingSource: 'device-only',
        reason: rows.length ? 'no row carried a host stamp — nothing to discipline the device counter with' : 'no row was kept — nothing to discipline'
      };
      return;
    }
    var lastResyncRow = resyncs && resyncs.length ? resyncs[resyncs.length - 1].idx : null;
    var anchors = [],
      dropped = 0,
      absent = 0,
      seam = null;
    for (var i = 0; i < rows.length; i += MOTION_AXIS_EVERY) {
      var r = rows[i];
      if (r.tMs == null || !isFinite(r.relNs)) {
        if (lastResyncRow === null || i >= lastResyncRow) absent++; // HA-1: post-resync only
        continue;
      }
      if (lastResyncRow !== null && i < lastResyncRow) {
        dropped++;
        continue;
      }
      var a = { devMs: r.relNs / 1e6, hostMs: r.tMs - base };
      if (seam === null && lastResyncRow !== null) seam = a;
      anchors.push(a);
    }
    if (seam !== null) resyncs[resyncs.length - 1].hostOffsetMs = Math.round(seam.hostMs - seam.devMs);
    var ax = DexClock.hostAxis(anchors, {});
    ax.applied = false;
    if (dropped > 0) ax.anchorsDroppedPreResync = dropped;
    ax.nAnchorsAbsent = absent; // HA-1: none reached the spine, so its own count is 0 by construction
    /* THE PROVENANCE VERDICT, READ BEFORE THE RATE (§7, and the suite's drawn-axis gate). `independent`
       alone cannot tell a real crystal from a counter synthesised as `index x an assumed rate` — the
       coarser the fabrication, the MORE independent it reads — so the two verdicts are spent together:
         drawn + independent   the counter carried no timing of its own, so the host stamps are all the
                               timing there is and the samples are PLACED on them → `host` (ECGDex's
                               relabel, not a refusal: leaving them on a fabricated rate is worse).
         drawn + inert host    neither column measured anything → `none`. This is the one arm
                               `timingBlock` cannot infer on its own: it reads `drawn` and answers
                               `host`, which would claim a host timeline this node never applied.
         real + inert host     one clock, the device's → `device`.
         real + independent    two clocks, and the correction below rode both → `device+host`.
         REFUSED (`ok:false`)  none of the four happened, and `clock.js` answers a refusal as a BARE
                               object — no `independent`, no `deviceDrawn` — so the two tests above
                               miss and this line used to fall to its last branch and publish
                               `device+host`: the tier that says a real host clock disciplined the
                               axis, on an axis whose own `applied:false` says nothing rode it. The
                               correction below is gated on `ax.ok`, and this token must obey the
                               same gate. A refusal states the ONE clock the rows ride — the device
                               column the spine hands back untouched — and a zero-span refusal
                               states none, because `clock.js` calls that column "not a clock". */
    var drawn = ax.deviceDrawn === true;
    ax.timingSource = ax.ok !== true ? (ax.spanMs != null && !(ax.spanMs > 0) ? 'none' : 'device') : ax.independent === false ? (drawn ? 'none' : 'device') : drawn ? 'host' : 'device+host';
    if (ax.ok && ax.independent !== false && typeof ax.correctionAt === 'function') {
      for (var j = 0; j < rows.length; j++) {
        var rr = rows[j];
        if (!isFinite(rr.relNs)) continue;
        rr.relNs += ax.correctionAt(rr.relNs / 1e6) * 1e6;
      }
      ax.applied = true;
    }
    rows._hostAxis = ax;
  }

  // The refusal every span and epoch grid of one stream shares (see `_mdCounterWatch`).
  function _counterLost(rows) {
    return !!(rows && rows._counterLoss);
  }
  // The first wall-clock stamp of a stream — its base for anchoring the per-stream device counter.
  function streamBaseMs(rows) {
    if (rows) for (var i = 0; i < rows.length; i++) if (rows[i] && rows[i].tMs != null) return rows[i].tMs;
    return null;
  }
  // seconds-from-t0Ms of a row. relNs is the precise device counter but is PER-STREAM (0 at THIS
  // stream's first sample), so it must be anchored to the stream's own wall-clock base before being
  // measured against the GLOBAL t0Ms — else a later-starting stream (e.g. the chest sensor, when
  // t0Ms = the earlier wrist start) is time-shifted by (streamStart − t0Ms). DEEP-AUDIT-II §7.2.
  // baseMs = streamBaseMs(theStream); pass it so the precise relNs lands on the right absolute instant.
  function relSecOf(r, t0Ms, baseMs) {
    if (isFinite(r.relNs) && baseMs != null && t0Ms != null) return (baseMs - t0Ms) / 1000 + r.relNs / 1e9;
    if (r.tMs != null && t0Ms != null) return (r.tMs - t0Ms) / 1000;
    if (isFinite(r.relNs)) return r.relNs / 1e9; // no wall-clock anchor available — stream-relative fallback
    return null;
  }
  /* MX-3 (Tern batch 175 F1) — A ROW COUNT IS NOT A SPAN. A burst of rows that share one stamp passes
     the row-count floor, because the floor counts rows and never asks where they sit. Twenty such
     epochs published `supineFrac 0.5`. An epoch whose stamps cover under `frac` of its own length
     (one sample interval of slack, so a window cut at the edge still passes) did not observe that
     window, whatever its count. `lo` and `hi` are the first and last stamp, in seconds. */
  function stampSpanShort(lo, hi, epLen, hz, frac) {
    if (!(epLen > 0) || lo === Infinity || hi === -Infinity) return false;
    return hi - lo + 1 / hz < frac * epLen;
  }
  // convert an ACC row's XYZ to g (gravity units) given its unit
  function toG(v, unit) {
    // DEEP-AUDIT-II §7.9 — mg is matched CASE-INSENSITIVELY (a `[mG]` header is still milli-g; the old
    // `unit === 'mg'` missed it and read the value as g → 1000× motion metrics). Gauss never reaches here
    // (routed to mag + converted to µT at the parse boundary); a plain 'g' that does is already in g.
    if (/^mg$/i.test(unit)) return v / 1000;
    if (unit === 'm/s2') return v / 9.80665; // §2.2 — SI acceleration → g
    return v;
  }

  /* §2.2 — THE MAGNITUDE ORACLE. A unit tag is a claim; gravity is a measurement. A worn accelerometer
     at rest reads |xyz| ≈ 1 g, so the median vector magnitude of a real ACC stream tells us which unit
     the file is ACTUALLY in — the same physics `classifyGravity` already relies on downstream, applied
     at the parse boundary where it can still prevent a mis-scale rather than inherit one.
     It REPORTS, it does not rescale: silently "correcting" a file would replace a declared unit with a
     guessed one, which is the fabrication this suite exists to prevent. `_unitSuspect` lets a consumer
     (or a future gate) see the disagreement; when the header declares nothing, the oracle supplies the
     honest inference instead of a default. */
  function inferAccUnit(rows) {
    if (!rows || rows.length < 8) return null;
    var mags = [];
    for (var i = 0; i < rows.length && mags.length < 2000; i += Math.max(1, Math.floor(rows.length / 2000))) {
      var r = rows[i];
      if (!r || !isFinite(r.x) || !isFinite(r.y) || !isFinite(r.z)) continue;
      mags.push(Math.sqrt(r.x * r.x + r.y * r.y + r.z * r.z));
    }
    if (mags.length < 8) return null;
    var med = median(mags);
    if (!isFinite(med) || med <= 0) return null;
    if (med > 300 && med < 3000) return 'mg'; // ~1000
    if (med > 0.3 && med < 3) return 'g'; // ~1
    if (med > 3 && med < 30) return 'm/s2'; // ~9.81
    return null; // nothing gravity-like — do not guess
  }
  /* NATIVE sample rate = MEDIAN inter-sample interval, never count ÷ span (DEEP-AUDIT-III §4.1).
     `(n-1)/(tLast-tFirst)` is the AVERAGE over the span, so it is depressed by exactly the coverage
     fraction: a dropout inflates the span without adding samples. On a real packet-lossy Verity ACC
     file it returned 18.68 Hz for a stream whose median delta is exactly 1/52 s — 64 % low. Every
     consumer treats the result as the NATIVE rate and sizes a window with it (actigraphy's ~1 s
     gravity baseline, respiratoryEffort's 10 s drift and 1.5 s cardiac moving averages, the 1.2 s
     breath refractory), so an under-stated rate makes each window too SHORT in real time and moves
     the surfaced Effort amplitude, Movement index and Immobile time.
     `respResample` in this same file already measured it correctly; this is that, hoisted. */
  /* THE RATE CAN CHANGE AFTER THE FIRST 4000 ROWS, about 150 s at 26 Hz, and the head alone never saw it.
     Sixteen blocks spread over the rest are held against the head. While each agrees within 5 % the head
     stands, so a stable stream keeps its bytes. When one disagrees, the answer is the median step over
     blocks of equal size from start to end, and `lo`/`hi` name the two extreme rates. */
  var MD_HZ_HEAD = 4000,
    MD_HZ_BLOCKS = 16,
    MD_HZ_BLOCK = 250,
    MD_HZ_AGREE = 0.05;
  function _mdSteps(rows, from, to, t0Ms, baseMs) {
    var d = [],
      prev = null;
    for (var i = from; i < to; i++) {
      var t = relSecOf(rows[i], t0Ms, baseMs);
      if (t == null) continue;
      if (prev != null && t > prev) d.push(t - prev);
      prev = t;
    }
    return d;
  }
  function sampleHzScan(rows, t0Ms) {
    var n = rows.length,
      baseMs = streamBaseMs(rows);
    var dm = median(_mdSteps(rows, 0, Math.min(n, MD_HZ_HEAD), t0Ms, baseMs));
    var head = isFinite(dm) && dm > 0 ? 1 / dm : NaN;
    if (n < MD_HZ_HEAD + MD_HZ_BLOCKS * MD_HZ_BLOCK) return { hz: head, lo: null, hi: null };
    var pool = _mdSteps(rows, 0, MD_HZ_BLOCK, t0Ms, baseMs),
      lo = isFinite(head) ? head : Infinity,
      hi = isFinite(head) ? head : -Infinity,
      agree = isFinite(head);
    for (var k = 0; k < MD_HZ_BLOCKS; k++) {
      var from = MD_HZ_HEAD + Math.floor((k * (n - MD_HZ_HEAD - MD_HZ_BLOCK)) / (MD_HZ_BLOCKS - 1));
      var d = _mdSteps(rows, from, from + MD_HZ_BLOCK, t0Ms, baseMs);
      var m = median(d);
      if (!(isFinite(m) && m > 0)) continue;
      pool = pool.concat(d);
      if (!(Math.abs(1 / m - head) <= MD_HZ_AGREE * head)) agree = false;
      if (1 / m < lo) lo = 1 / m;
      if (1 / m > hi) hi = 1 / m;
    }
    if (agree) return { hz: head, lo: null, hi: null };
    var pm = median(pool);
    return isFinite(pm) && pm > 0 ? { hz: 1 / pm, lo: lo, hi: hi } : { hz: NaN, lo: null, hi: null };
  }
  function sampleHz(rows, t0Ms) {
    if (rows.length < 3) return NaN;
    var baseMs = streamBaseMs(rows);
    var hz = sampleHzScan(rows, t0Ms).hz;
    if (isFinite(hz)) return hz;
    // LAST RESORT — no usable inter-sample deltas at all (unstamped rows). Span-based IS the defect
    // above, so it is reached only where the honest measurement is impossible.
    var a = relSecOf(rows[0], t0Ms, baseMs),
      b = relSecOf(rows[rows.length - 1], t0Ms, baseMs);
    if (a == null || b == null || b <= a) return NaN;
    return (rows.length - 1) / (b - a);
  }

  // ════════════════════════════════════════════════════════════════════════
  //  BODY POSITION — gravity-vector decomposition (Rocha et al. 2026 [Ro26])
  //  Device-frame convention (documented, uncalibrated → the LABEL is
  //  experimental-tier; the gravity ANGLES are measured). For the Polar H10 on its
  //  strap: X ≈ the long axis of the body, Y ≈ medio-lateral, Z ≈ antero-posterior.
  //    supine   gz > 0     prone   gz < 0     upright  |gx|     lateral  the rest
  //  Two sources outside this suite give the X axis. The README of
  //  kr4ckhe4d/polar-ble-dashboard reads about −1000 mg on X for an upright wearer.
  //  openholter/posture.py of JoonasFI/OpenHolter puts the long axis of the body near
  //  sensor X. No axis drawing of Polar was found. Until 2026-12-27 this text and the
  //  rule below had X and Y the other way round, so a person on the side read upright.
  //  A strap can sit upside down, which turns the signs of X and Y. So both signs of X
  //  are upright, and no side is named left or right.
  //  THE MOUNT DECIDES. A device whose mount is not known (an armband, a wrist device)
  //  keeps supine and prone, and each other direction is `unknown` · `mount-unknown`.
  //  ⚠️ THE Z SIGN IS FLEET-WIDE, NOT NODE-LOCAL. An accelerometer at rest reads
  //  +1 g on the axis pointing UP, so a chest sensor worn anterior-face-out reads
  //  gz > 0 when the wearer is SUPINE. ECGDex (`uz > 0 ? 'Supine' : 'Prone'`) and
  //  PPGDex both already encode that; MotionDex had it INVERTED until 2026-07-20,
  //  which labelled a real supine night 100 % prone off the same H10 ACC that
  //  ECGDex read as supine (owner-confirmed supine; chest Z measured +973 mg).
  //  Its own synthetic twin emitted gravity on −Z under the comment "supine", so
  //  the golden agreed with the bug and never caught it — see
  //  briefs/POSTURE-SIGN-AND-NADIR-LABELS-2026-07-20-BRIEF.md.
  // ════════════════════════════════════════════════════════════════════════
  var POSITIONS = ['supine', 'prone', 'lateral', 'upright', 'unknown'];
  var MOUNT_H10 = 'h10-strap'; // the one mount whose axes have a source
  /* The version of the posture rule, for `motion.postureRule`. An export with no such key holds the labels
     of the first rule, which had upright and side the other way round. ECGDex writes the same number at `timeseries.postureRule`. */
  var POSTURE_RULE = 2;
  function postureOf(gx, gy, gz, mount) {
    var mag = Math.sqrt(gx * gx + gy * gy + gz * gz);
    if (!(mag > 0.4) || mag > 2.0) return { pos: 'unknown', reason: null }; // not ~1g static → moving / off
    // Fixed-THRESHOLD, Z-first scheme, with the cutoffs of ECGDex `_posture`: |uz|>=0.7 ⇒ supine/prone
    // by the z sign; else |ux|>=0.55 ⇒ upright; else lateral. It replaced an ARGMAX scheme that
    // over-reported supine in the intermediate-tilt band. Deep-audit finding H (2026-07-22).
    if (Math.abs(gz / mag) >= 0.7) return { pos: gz > 0 ? 'supine' : 'prone', reason: null };
    if (mount !== MOUNT_H10) return { pos: 'unknown', reason: 'mount-unknown' };
    return { pos: Math.abs(gx / mag) >= 0.55 ? 'upright' : 'lateral', reason: null };
  }
  function classifyGravity(gx, gy, gz, mount) {
    return postureOf(gx, gy, gz, mount).pos;
  }
  /* MZ-1 (residue 2026-12-03-motiondex-constant-zero-axis-reads-as-posture) — AN AXIS THAT NEVER
     MOVES IS NOT A MEASURED AXIS. `classifyGravity` asks only for a magnitude over 0.4 g, so with Z
     dead a propped-supine night at 0.6 g on X and on Y normalized to an upright vector: `supineFrac 0`,
     `dwellFrac.upright 1`, `sqi` 1 with no flag, and an `upright` export event. The value cannot tell
     a dead axis from a resting one (0 is a legal sample, §∅), so the test is RUN LENGTH against the
     stream's own other axes: an axis is stuck when one unbroken run of one value covers
     MD_STUCK_RUN_FRAC of its finite samples WHILE another axis of the same rows is not stuck. A real
     sensor carries noise on every axis, and the still axes of this corpus hold a value for a few
     samples. All three axes stuck is the flatline that `motionSQI` already measures, and it is not
     this defect. Under MD_STUCK_MIN_SAMPLES the question has no answer and the result is null.
     Returns the stuck axis names, [] when none, or null when it could not ask.

     A STUCK AXIS ALONE DOES NOT REFUSE. An axis that lies across gravity reads near 0 for a whole
     night, and a stream drawn on one axis is this suite's own idiom. The second witness is physical:
     a resting accelerometer reads 1 g, and a dead axis can only HIDE a part of it. `axisStuckRefusal`
     refuses when an axis is stuck AND the median magnitude of the rows is under
     MD_STUCK_GRAVITY_FLOOR. The probe of the residue row reads 0.85 g there; a live stream reads 1 g. */
  var MD_STUCK_RUN_FRAC = 0.9;
  var MD_STUCK_MIN_SAMPLES = 60;
  var MD_STUCK_GRAVITY_FLOOR = 0.9; // g
  var MD_AXES = ['x', 'y', 'z'];
  function stuckAxes(accRows) {
    if (!accRows || !accRows.length) return null;
    var stuck = [],
      undecided = 0;
    for (var a = 0; a < MD_AXES.length; a++) {
      var k = MD_AXES[a],
        run = 0,
        best = 0,
        nFinite = 0,
        prev = null;
      for (var i = 0; i < accRows.length; i++) {
        var v = accRows[i][k];
        if (v == null || !isFinite(v)) continue;
        nFinite++;
        run = v === prev ? run + 1 : 1;
        prev = v;
        if (run > best) best = run;
      }
      if (nFinite < MD_STUCK_MIN_SAMPLES) undecided++;
      else if (best >= Math.ceil(MD_STUCK_RUN_FRAC * nFinite)) stuck.push(k);
    }
    if (undecided === MD_AXES.length) return null;
    // every axis stuck is a flatline, and an axis too short to ask is not a live witness
    if (stuck.length + undecided >= MD_AXES.length) return [];
    return stuck;
  }
  function axisStuckRefusal(accRows, unit) {
    var stuck = stuckAxes(accRows);
    if (!stuck || !stuck.length || !unit) return null;
    var mags = [];
    for (var i = 0; i < accRows.length; i++) {
      var gx = toG(accRows[i].x, unit),
        gy = toG(accRows[i].y, unit),
        gz = toG(accRows[i].z, unit);
      var m = Math.sqrt(gx * gx + gy * gy + gz * gz);
      if (isFinite(m)) mags.push(m);
    }
    if (!mags.length) return null;
    var medG = median(mags);
    if (!(medG < MD_STUCK_GRAVITY_FLOOR)) return null;
    return { reason: 'axis-stuck', stuckAxes: stuck, medianG: Math.round(medG * 1000) / 1000 };
  }
  var MD_POSTURE_EPOCH_SEC = 30; // s: one posture for each epoch, in the engine and in a loaded export
  function postureRuns(position) {
    var track = position && position.hasData ? position.track : null;
    if (!track || !track.length || track[0].tStartMs == null) return null;
    var stepMs = position.epochSec * 1000,
      runs = [];
    for (var i = 0; i < track.length; i++) {
      var pos = track[i].pos === 'unknown' ? null : track[i].pos,
        why = pos == null ? track[i].reason || 'no-posture-label' : null,
        last = runs[runs.length - 1];
      if (last && last.pos === pos && last.reason === why) last.endMs = track[i].tStartMs + stepMs;
      else runs.push({ startMs: track[i].tStartMs, endMs: track[i].tStartMs + stepMs, pos: pos, reason: why });
    }
    return runs;
  }
  function bodyPosition(accRows, t0Ms, durSec, unit, mount) {
    if (!accRows || accRows.length < 10) return { hasData: false };
    // ∅ no unit ⇒ no magnitude means anything; `toG` would read the stream as already-in-g
    if (!unit) return { hasData: false, reason: 'unit-unknown' };
    /* ∅ NO MEASURED DURATION, NO EPOCH GRID. `durSec` arrives as 0 when `durationOf` could not time a
       single row (see `durMeasured` in compute), and `Math.max(1, Math.ceil(0 / 30))` turned that
       absence into ONE 30 s epoch holding the whole stream: every row landed at epoch 0, one median
       decided the posture, and the node published `supineFrac: 1` beside `coveredEpochs: 1` with no
       reason attached — for a recording whose length it had just called unknown. Measured on a
       400-row stream whose stamps never advance: `durSec: null`, `coveredEpochs: 1`,
       `supineFrac: 1`, `dwellFracReason: null`. A distribution needs a measured axis, and the
       refusal names why this one has none (§∅). The `covered === 0` refusal below is the sibling
       case — there the axis was measured and no epoch held a sample. */
    if (_counterLost(accRows)) return { hasData: false, reason: 'counter-lost-time' };
    if (!(durSec > 0)) return { hasData: false, reason: 'duration-unknown' };
    /* MZ-1 — a gravity vector needs three measured axes. With one stuck, no epoch has a posture. */
    var stuckP = axisStuckRefusal(accRows, unit);
    if (stuckP) return { hasData: false, reason: stuckP.reason, stuckAxes: stuckP.stuckAxes, medianG: stuckP.medianG };
    var baseMs = streamBaseMs(accRows); // §7.2 anchor
    var epoch = MD_POSTURE_EPOCH_SEC;
    var nE = Math.max(1, Math.ceil(durSec / epoch));
    // bucket gravity (slow-averaged XYZ) per epoch via component medians
    var bx = [],
      by = [],
      bz = [];
    var pLo = new Float64Array(nE).fill(Infinity),
      pHi = new Float64Array(nE).fill(-Infinity);
    for (var e = 0; e < nE; e++) {
      bx.push([]);
      by.push([]);
      bz.push([]);
    }
    for (var i = 0; i < accRows.length; i++) {
      var s = relSecOf(accRows[i], t0Ms, baseMs);
      if (s == null || s < 0) continue;
      var idx = Math.min(nE - 1, Math.floor(s / epoch));
      if (s < pLo[idx]) pLo[idx] = s;
      if (s > pHi[idx]) pHi[idx] = s;
      bx[idx].push(toG(accRows[i].x, unit));
      by[idx].push(toG(accRows[i].y, unit));
      bz[idx].push(toG(accRows[i].z, unit));
    }
    /* MP-1 (Tern batch 117 M1) — the sample rate the coverage floor reads, measured the way
       `actigraphy` measures it. */
    var hzP = sampleHz(accRows, t0Ms);
    if (!isFinite(hzP) || hzP <= 0) hzP = accRows.length / Math.max(1, durSec);
    var nLowCovPos = 0;
    var track = [],
      covered = 0, // epochs that HAD accelerometer samples — the dwell-fraction denominator
      nMountUnknown = 0, // read, and neither supine nor prone, on a device whose mount is not known
      dwell = { supine: 0, prone: 0, lateral: 0, upright: 0, unknown: 0 };
    for (e = 0; e < nE; e++) {
      if (!bx[e].length) {
        // NOT RECORDING this epoch (gap / before the sensor started). It leaves the denominator
        // entirely — it is neither a posture nor "unknown posture". Counting it dilutes every
        // dwellFrac (a longer wrist file's tail then halves a real supineFrac). DEEP-AUDIT-II §7.4 —
        // the CLEAN mirror of the seen/covered fix `actigraphy` already carries (:298-323). The track
        // keeps 'unknown' so the timeline stays dense and the posture_change export skips it.
        track.push({ tStartMs: t0Ms != null ? t0Ms + e * epoch * 1000 : null, pos: 'unknown', reason: 'no-samples' });
        continue;
      }
      /* MP-1 (Tern batch 117 M1) — ONE SAMPLE IS NOT COVERAGE HERE EITHER. The epoch counted as
         covered on its first row and carried a posture for the full 30 s, so a dropout with one row
         per epoch published `supineFrac 1` and a `posture_change` event. An epoch under
         ACT_MIN_EPOCH_COVERAGE of the rows its own length should hold is refused at the epoch, with
         the reason beside it, and counted at the night. `actigraphy` reads the same floor. */
      var epLenP = Math.min(epoch, durSec - e * epoch);
      if (epLenP > 0 && (bx[e].length < ACT_MIN_EPOCH_COVERAGE * hzP * epLenP || stampSpanShort(pLo[e], pHi[e], epLenP, hzP, ACT_MIN_EPOCH_COVERAGE))) {
        nLowCovPos++;
        track.push({ tStartMs: t0Ms != null ? t0Ms + e * epoch * 1000 : null, pos: 'unknown', reason: 'low-coverage' });
        continue;
      }
      covered++;
      var got = postureOf(median(bx[e]), median(by[e]), median(bz[e]), mount);
      dwell[got.pos]++;
      if (got.reason === 'mount-unknown') nMountUnknown++;
      var seg = { tStartMs: t0Ms != null ? t0Ms + e * epoch * 1000 : null, pos: got.pos };
      if (got.reason) seg.reason = got.reason;
      track.push(seg);
    }
    /* §∅ — A DISTRIBUTION OVER NO COVERED EPOCH IS NOT A DISTRIBUTION. `covered` counts only the
       epochs that HELD samples (§7.4 above), so a wholly gapped stream reaches here with
       `covered === 0`. The old denominator guard then published 0 for every posture and a
       `supineFrac` of 0, which the KPI drew as `Supine time 0%` — a positional-OSA target MET,
       over a night nothing was read. Zero of zero epochs is null, and the reason is named.
       `hasData` STAYS TRUE: the epoch count and the track describe this stream truthfully, and
       `positionPop` already reports `0 recorded epochs of N in the span`. */
    var noCover = covered === 0;
    var frac = {};
    for (var k = 0; k < POSITIONS.length; k++) frac[POSITIONS[k]] = noCover ? null : dwell[POSITIONS[k]] / covered;
    /* ∅ NO RULE LOOKED, SO THE SHARE IS NULL AND NOT 0. No record gives the sign of the side axis, so
       `left` and `right` are never measured. The two keys stay for the readers of older exports. On a
       device whose mount is not known, nobody measures upright or lateral either. */
    frac.left = null;
    frac.right = null;
    if (mount !== MOUNT_H10) {
      frac.upright = null;
      frac.lateral = null;
    }
    /* A SHARE OF KNOWN POSTURES NEEDS ONE (Jay MOT-1). A strap that is off, noise, or a stream in the
       wrong unit classifies every covered epoch `unknown`. `frac.supine` is then 0 of N, and the KPI
       drew `Supine time 0%`, the best answer it can give. `dwellFrac` stays: `unknown 1` is measured.
       With some known epochs the share stays over the covered ones and `unknownFrac` goes beside it.
       A `mount-unknown` epoch was read as neither supine nor prone, so it answers the supine question:
       a night of such epochs has a measured supine share of 0. */
    var noPosture = !noCover && dwell.unknown - nMountUnknown === covered;
    var supineFrac = noPosture ? null : frac.supine;
    return {
      hasData: true,
      epochSec: epoch,
      track: track,
      dwellEpochs: dwell,
      epochs: nE,
      coveredEpochs: covered,
      lowCoverageEpochs: nLowCovPos,
      dwellFrac: frac,
      mount: mount || null,
      mountUnknownEpochs: nMountUnknown,
      postureRule: covered > 0 ? POSTURE_RULE : null,
      supineFrac: supineFrac,
      supineFracReason: noCover ? 'no-covered-epoch' : noPosture ? 'no-known-posture' : null,
      unknownFrac: frac.unknown,
      dwellFracReason: noCover ? 'no-covered-epoch' : null
    };
  }

  // ════════════════════════════════════════════════════════════════════════
  //  ACTIGRAPHY — de-gravitated activity counts + movement / immobility epochs
  // ════════════════════════════════════════════════════════════════════════
  /* A row under this magnitude holds no gravity, and a share of such rows over this limit reads as a
     sensor that is off. `actigraphy` and `motionSQI` share both. */
  var SENSOR_OFF_G = 0.05,
    SENSOR_OFF_SHARE = 0.2,
    SENSOR_OFF_MIN_KEPT = 0.5;
  function actigraphy(accRows, t0Ms, durSec, unit) {
    if (!accRows || accRows.length < 10) return { hasData: false };
    if (!unit) return { hasData: false, reason: 'unit-unknown' };
    /* ∅ the bodyPosition refusal, for the same absence: an untimed stream was floored into a single
       fabricated 30 s epoch, and the de-gravitation window was sized from a rate measured against
       that fabrication (see the `hz` line below). Measured: `durSec: null` beside `hz: 400` — the
       ROW COUNT published as a sample rate — and `immobileFrac: 1` over one epoch. */
    if (_counterLost(accRows)) return { hasData: false, reason: 'counter-lost-time' };
    if (!(durSec > 0)) return { hasData: false, reason: 'duration-unknown' };
    /* MZ-1 — the activity count is a magnitude over three axes. With one stuck it undercounts, and
       an undercount reads as stillness. */
    var stuckA = axisStuckRefusal(accRows, unit);
    if (stuckA) return { hasData: false, reason: stuckA.reason, stuckAxes: stuckA.stuckAxes, medianG: stuckA.medianG };
    var baseMs = streamBaseMs(accRows); // §7.2 anchor
    var hz = sampleHz(accRows, t0Ms);
    var hzScan = sampleHzScan(accRows, t0Ms);
    /* Reachable only over a MEASURED span now that the guard above refuses a zero one, so this
       divides a row count by real seconds rather than by `Math.max(1, 0)` — which is what published
       the row count as a sample rate. */
    if (!isFinite(hz) || hz <= 0) hz = accRows.length / Math.max(1, durSec);
    var mags = new Float32Array(accRows.length);
    for (var i = 0; i < accRows.length; i++) {
      var gx = toG(accRows[i].x, unit),
        gy = toG(accRows[i].y, unit),
        gz = toG(accRows[i].z, unit);
      mags[i] = Math.sqrt(gx * gx + gy * gy + gz * gz);
    }
    // gravity baseline via ~1s moving average → dynamic (de-gravitated) magnitude
    var w = Math.max(3, Math.round(hz));
    var base = movavg(mags, w);
    var epoch = 30,
      nE = Math.max(1, Math.ceil(durSec / epoch));
    var counts = new Float64Array(nE);
    // per-epoch SAMPLE COUNT — 0 means the accelerometer was NOT RECORDING that epoch. Without this an
    // uncovered epoch scores counts=0 ⇒ moving=false ⇒ counted as IMMOBILE, i.e. a recording gap
    // fabricates stillness. `moving` is therefore TRI-STATE (true / false / null-for-no-coverage) and
    // uncovered epochs leave the immobileFrac denominator entirely.
    var seen = new Uint32Array(nE);
    /* ∅ IM-2 · a constant-magnitude epoch. A device lying on a table reports one value for every row, so
       its dynamic-g is ~0 and the epoch scored `moving:false`, immobile, from a span nobody wore it. A
       WORN still wrist still shows sensor noise, so the test is the longest run of identical (x, y, z)
       rows as a share of the epoch's rows, never the value 1 g. `runLen[e]` is the longest run so far
       and `curRun` the run in progress. */
    var runLen = new Uint32Array(nE);
    var curRun = 0,
      curIdx = -1,
      px = null,
      py = null,
      pz = null;
    var aLo = new Float64Array(nE).fill(Infinity),
      aHi = new Float64Array(nE).fill(-Infinity);
    var MOVE_G = 0.02; // ~20 mg dynamic threshold
    /* ∅ SENSOR OFF (Tern ruling #19565) · a row under SENSOR_OFF_G holds no gravity, so no worn device
       wrote it. Such a row has no dynamic-g, so an epoch of them scored `moving:false`, immobile. An
       epoch with more than SENSOR_OFF_SHARE of these rows leaves the covered set. Both limits are the
       ones `motionSQI` reads for its `sensor-off` flag.
       The 1 s moving average mixes an off row into its neighbours, and the step reads as movement. So
       `offDrop` also marks each row within one average window of an off row. A marked row enters no
       count, no mean and no window. It still counts in `seen`, because the device recorded it. */
    var offRows = new Uint32Array(nE),
      kept = new Uint32Array(nE),
      offDrop = new Uint8Array(accRows.length);
    for (var od = 0, offLo = -Infinity, offHi = Infinity; od < accRows.length; od++) {
      var oh = accRows.length - 1 - od;
      if (mags[od] < SENSOR_OFF_G) offLo = od;
      if (mags[oh] < SENSOR_OFF_G) offHi = oh;
      if (od - offLo <= w) offDrop[od] = 1;
      if (offHi - oh <= w) offDrop[oh] = 1;
    }
    var prevS = null,
      nBack = 0; // rows that step back in time
    /* MET-3 · THE THREE RAW-MAGNITUDE STATISTICS other actigraphy tools publish, over the SAME covered
       epochs as `movementIndex`, so each one shares its denominator and its refusals.
         ENMO  = max(0, |a| − 1 g), per sample (van Hees et al. 2013, PLoS ONE 8:e61691,
                 doi:10.1371/journal.pone.0061691). It subtracts a fixed 1 g, so a
                 gain or offset error of the device enters it one for one; this node runs no
                 autocalibration step, which is why the registry grades it `experimental`.
         MAD   = mean |r − r̄| over a 5 s window of the vector magnitude r (Vähä-Ypyä et al. 2015, Clin Physiol
                 Funct Imaging 35:64-70, doi:10.1111/cpf.12127),
                 then the mean over the windows. It reads deviation from the window's own mean, so a
                 constant offset cancels.
         mean acceleration = the mean of |a| itself.
       `wOf[i]` keeps each row's window so the second pass can read the window mean; -1 marks a row the
       first pass skipped. `wEp[w]` keeps the window's epoch, so a window inherits its epoch's verdict. */
    var MAD_WIN_SEC = 5;
    var nW = Math.max(1, Math.ceil(durSec / MAD_WIN_SEC));
    var wSum = new Float64Array(nW),
      wN = new Uint32Array(nW),
      wAbs = new Float64Array(nW),
      wEp = new Int32Array(nW).fill(-1),
      wOf = new Int32Array(accRows.length).fill(-1);
    var enmoSum = new Float64Array(nE),
      magSum = new Float64Array(nE);
    /* MET-7a · NON-WEAR BY THE VAN HEES BLOCK CRITERION (van Hees et al. 2011, PLoS ONE 6:e22922,
       doi:10.1371/journal.pone.0022922). The paper reads each axis over consecutive 30 min blocks and
       calls a block non-wear when the standard deviation is under 3.0 mg on at least two of the three
       axes, or when the value range is under 50 mg on at least two of the three axes. The paper
       derived the criterion on a wrist. Nobody validated it on a chest, and a still sleeper on the
       chest can satisfy the range arm, so the registry grades the share `experimental`.
       `bk*` hold the per-axis n, sum, sum of squares, minimum and maximum in g, axis-major (3 per block). */
    var NW_BLOCK_SEC = 1800,
      NW_SD_G = 0.003,
      NW_RANGE_G = 0.05,
      NW_EP_PER_BLOCK = NW_BLOCK_SEC / epoch;
    var nB = Math.floor(durSec / NW_BLOCK_SEC);
    var bkN = new Float64Array(Math.max(1, nB)),
      bkSum = new Float64Array(3 * Math.max(1, nB)),
      bkSq = new Float64Array(3 * Math.max(1, nB)),
      bkLo = new Float64Array(3 * Math.max(1, nB)).fill(Infinity),
      bkHi = new Float64Array(3 * Math.max(1, nB)).fill(-Infinity);
    for (i = 0; i < accRows.length; i++) {
      var s = relSecOf(accRows[i], t0Ms, baseMs);
      if (s == null) continue;
      if (prevS != null && s < prevS) nBack++;
      prevS = s;
      if (s < 0) continue;
      var idx = Math.min(nE - 1, Math.floor(s / epoch));
      seen[idx]++;
      if (mags[i] < SENSOR_OFF_G) offRows[idx]++;
      if (!offDrop[i]) {
        kept[idx]++;
        var wi = Math.min(nW - 1, Math.floor(s / MAD_WIN_SEC));
        wOf[i] = wi;
        wEp[wi] = idx;
        wSum[wi] += mags[i];
        wN[wi]++;
        magSum[idx] += mags[i];
        if (mags[i] > 1) enmoSum[idx] += mags[i] - 1;
      }
      var bi = Math.floor(s / NW_BLOCK_SEC);
      if (bi < nB) {
        bkN[bi]++;
        for (var ax = 0; ax < 3; ax++) {
          var gv = toG(ax === 0 ? accRows[i].x : ax === 1 ? accRows[i].y : accRows[i].z, unit);
          var bk = 3 * bi + ax;
          bkSum[bk] += gv;
          bkSq[bk] += gv * gv;
          if (gv < bkLo[bk]) bkLo[bk] = gv;
          if (gv > bkHi[bk]) bkHi[bk] = gv;
        }
      }
      if (idx === curIdx && accRows[i].x === px && accRows[i].y === py && accRows[i].z === pz) curRun++;
      else curRun = 1;
      curIdx = idx;
      px = accRows[i].x;
      py = accRows[i].y;
      pz = accRows[i].z;
      if (curRun > runLen[idx]) runLen[idx] = curRun;
      if (s < aLo[idx]) aLo[idx] = s;
      if (s > aHi[idx]) aHi[idx] = s;
      var dyn = Math.abs(mags[i] - base[i]);
      if (dyn > MOVE_G && !offDrop[i]) counts[idx] += dyn;
    }
    for (i = 0; i < accRows.length; i++) if (wOf[i] >= 0) wAbs[wOf[i]] += Math.abs(mags[i] - wSum[wOf[i]] / wN[wOf[i]]);
    /* the parser hangs the seam list on the row array itself (`out._clockResyncs`, :289), so the
       signal is already in scope here — no signature change, and no new parameter for a caller to
       forget to pass. */
    /* …AND THE SEAMS THE BOX RECORDED AT ARRIVAL, which the counter-step scan cannot see (see
       `parseAccSeams`). Both instruments feed ONE verdict, so a recorded seam refuses exactly what a
       resync refuses: §∅'s owner ruling 2026-09-17 keys on the discontinuity, not on which
       instrument found it. A row the reader could not place refuses nothing — an over-refusal reads
       exactly like a correct one, and `_mdSeamState` names the unplaced rows instead. */
    var _recSeams = placeRecordedAccSeams(accRows && accRows._recordedSeams, accRows, t0Ms, baseMs);
    var _seam = !!(accRows && accRows._clockResyncs && accRows._clockResyncs.length) || _recSeams.seamIdx.length > 0;
    /* ── §∅ A BLANKING RUN FABRICATES STILLNESS, AND `seen` CANNOT SEE IT ────────────────────────
       The coverage guard above exists because "an uncovered epoch scores counts=0 ⇒ moving=false ⇒
       counted as IMMOBILE, i.e. a recording gap fabricates stillness". A recorded blanking run does
       the SAME THING through a door that guard cannot watch: the rows are present, so `seen[idx]`
       counts them, but they hold one constant, so their dynamic-g is ~0 and the epoch scores
       `moving:false` — IMMOBILE, from samples nobody measured. The error runs toward "still", which
       for a sleep/staging consumer is the direction that matters.

       So a blanked epoch leaves the covered set exactly as an unrecorded one does — refuse at the
       EPOCH (the window that contains absent input), annotate at the NIGHT (the fraction carries its
       reduced denominator). That is §∅'s refuse-vs-annotate line applied at the level where the
       window actually sits, and it reuses the tri-state already here rather than inventing a second
       mechanism. Spans are absolute ms from the sidecar's own stamps (see parseAccRuns). */
    var blanked = new Uint8Array(nE);
    var nBlankEpochs = 0;
    var _spans = accRows && accRows._blankSpans;
    if (_spans && _spans.length && t0Ms != null) {
      for (var bi = 0; bi < _spans.length; bi++) {
        var be0 = Math.floor((_spans[bi].t0Ms - t0Ms) / 1000 / epoch);
        var be1 = Math.floor((_spans[bi].t1Ms - t0Ms) / 1000 / epoch);
        if (!isFinite(be0) || !isFinite(be1)) continue;
        for (var ee = Math.max(0, be0); ee <= Math.min(nE - 1, be1); ee++) blanked[ee] = 1;
      }
    }
    /* The stream's own noise floor: the median, over the epochs that hold rows, of the longest-run share.
       A stream whose epochs normally carry noise has a low median, and an epoch at or above
       CONST_RUN_SHARE then stands out as the odd one. A stream that is flat in most epochs has no noise
       to compare against (a coarse sensor, or a night off the wrist), so it flags nothing. */
    var CONST_RUN_SHARE = 0.9,
      CONST_REF_MAX = 0.5;
    var runShare = [];
    for (var re = 0; re < nE; re++) if (seen[re]) runShare.push(runLen[re] / seen[re]);
    runShare.sort(function (a, b) {
      return a - b;
    });
    var refShare = runShare.length ? runShare[Math.floor(runShare.length / 2)] : 1;
    var constRefOk = refShare < CONST_REF_MAX;
    var epochs = [],
      immobile = 0,
      covered = 0,
      nLowCovEpochs = 0,
      nConstEpochs = 0,
      nOffEpochs = 0,
      total = 0;
    var okEp = new Uint8Array(nE),
      recEp = new Uint8Array(nE),
      covSamples = 0,
      enmoTot = 0,
      magTot = 0;
    for (var e = 0; e < nE; e++) {
      var tEp = t0Ms != null ? t0Ms + e * epoch * 1000 : null;
      if (!seen[e]) {
        epochs.push({ tStartMs: tEp, count: null, moving: null }); // NOT RECORDING — never "immobile"
        continue;
      }
      /* ∅ ONE SAMPLE IS NOT COVERAGE. `seen[e] > 0` marked an epoch covered on a single row, so a
         dropout that left a few samples scored `moving:false` — IMMOBILE — over a window nobody
         measured (`immobileFrac 0.8` where the intact stream reads 0). An epoch holding under
         ACT_MIN_EPOCH_COVERAGE of the samples its own length should hold, at the measured rate, is
         refused at the EPOCH and annotated at the NIGHT, by the RR_MIN_WIN_COVERAGE precedent. The
         last epoch is judged against its own, shorter span. */
      var epLen = Math.min(epoch, durSec - e * epoch);
      if (epLen > 0 && (seen[e] < ACT_MIN_EPOCH_COVERAGE * hz * epLen || stampSpanShort(aLo[e], aHi[e], epLen, hz, ACT_MIN_EPOCH_COVERAGE))) {
        nLowCovEpochs++;
        epochs.push({ tStartMs: tEp, count: null, moving: null, reason: 'low-coverage' });
        continue;
      }
      if (blanked[e]) {
        // RECORDED, but the box says the signal was absent here — never "immobile" either.
        nBlankEpochs++;
        epochs.push({ tStartMs: tEp, count: null, moving: null, reason: 'blanking-run' });
        continue;
      }
      recEp[e] = 1; // MET-7a · recorded and not blanked: a non-wear block may stand on it
      /* The second arm: off rows spread through the epoch mark most of its rows, and the count of a
         minority of the rows is not the count of the epoch. */
      if (offRows[e] && (offRows[e] / seen[e] > SENSOR_OFF_SHARE || kept[e] < SENSOR_OFF_MIN_KEPT * seen[e])) {
        nOffEpochs++;
        epochs.push({ tStartMs: tEp, count: null, moving: null, reason: 'sensor-off' });
        continue;
      }
      if (constRefOk && runLen[e] / seen[e] >= CONST_RUN_SHARE) {
        // WORN-LOOKING noise is absent here: the device reported one value, so stillness is unmeasured.
        nConstEpochs++;
        epochs.push({ tStartMs: tEp, count: null, moving: null, reason: 'constant-magnitude' });
        continue;
      }
      covered++;
      okEp[e] = 1;
      covSamples += kept[e];
      enmoTot += enmoSum[e];
      magTot += magSum[e];
      counts[e] *= (ACT_REF_HZ * epoch) / kept[e];
      var moving = counts[e] > 1.0; // Σ dynamic-g of a full 30 s epoch at ACT_REF_HZ
      if (!moving) immobile++;
      total += counts[e];
      epochs.push({ tStartMs: tEp, count: counts[e], moving: moving });
    }
    /* MET-3 · a window counts only inside a covered epoch, and only with 2 rows or more: a deviation
       from the mean of one row is 0 by construction, not a measured stillness. */
    /* MET-7a · a block is judged only when every one of its 60 epochs is recorded and not blanked.
       A constant-magnitude epoch STAYS in, because a device lying still off the body is the thing
       this criterion looks for. A clock seam places rows in the wrong block, so a seam refuses the
       share, as it refuses `immobileFrac`. */
    var nwBlocks = 0,
      nwJudged = 0,
      nwBySd = 0,
      nwByRange = 0;
    for (var b = 0; b < nB; b++) {
      var full = bkN[b] >= 2;
      for (var be = b * NW_EP_PER_BLOCK; full && be < (b + 1) * NW_EP_PER_BLOCK; be++) if (!recEp[be]) full = false;
      if (!full) continue;
      nwJudged++;
      var sdAx = 0,
        rgAx = 0;
      for (var bx = 0; bx < 3; bx++) {
        var k = 3 * b + bx,
          mu = bkSum[k] / bkN[b];
        var sd = Math.sqrt(Math.max(0, (bkSq[k] - bkN[b] * mu * mu) / (bkN[b] - 1)));
        if (sd < NW_SD_G) sdAx++;
        if (bkHi[k] - bkLo[k] < NW_RANGE_G) rgAx++;
      }
      if (sdAx >= 2) nwBySd++;
      if (rgAx >= 2) nwByRange++;
      if (sdAx >= 2 || rgAx >= 2) nwBlocks++;
    }
    var nwReason = _seam ? 'clock-seam' : nB === 0 ? 'span-below-block' : nwJudged === 0 ? 'no-complete-block' : null;
    var circ = circadianNonparametric(okEp, kept, enmoSum, t0Ms, nE, epoch, _seam);
    var madTot = 0,
      madWins = 0;
    for (var wj = 0; wj < nW; wj++) {
      if (wN[wj] < 2 || wEp[wj] < 0 || !okEp[wEp[wj]]) continue;
      madTot += wAbs[wj] / wN[wj];
      madWins++;
    }
    /* p95 ENMO · the 95th percentile of per-sample ENMO, max(0, |a| − 1), over the samples of the
       covered epochs, the population `meanEnmoG` averages. A 5 s window lies inside one 30 s epoch, so
       `wEp` names each row's epoch. The percentile interpolates linearly between order statistics at
       rank (n − 1)·0.95, the numpy default, so a comparator that reads the same samples reads the
       same value. A night with no covered sample is null under `accelStatsReason`. */
    var p95Enmo = null;
    if (covSamples) {
      var enmoCov = new Float64Array(covSamples),
        nCov = 0;
      for (i = 0; i < accRows.length; i++) {
        if (wOf[i] < 0 || !okEp[wEp[wOf[i]]] || nCov >= covSamples) continue;
        enmoCov[nCov++] = mags[i] > 1 ? mags[i] - 1 : 0;
      }
      var sorted = enmoCov.subarray(0, nCov).sort();
      if (nCov) {
        var rk = (nCov - 1) * 0.95,
          lo = Math.floor(rk);
        p95Enmo = lo + 1 < nCov ? sorted[lo] + (rk - lo) * (sorted[lo + 1] - sorted[lo]) : sorted[lo];
      }
    }
    /* ∅ A file with its rows out of time order reads a false rate from the steps that run forward, so every
       epoch fails the coverage floor. `no-covered-epoch` then hides the cause, so the reason names it. */
    var noCoverReason = nBack >= ACT_DISORDER_SHARE * accRows.length ? 'rows-out-of-time-order' : nOffEpochs > nLowCovEpochs + nBlankEpochs + nConstEpochs ? 'sensor-off' : 'no-covered-epoch';
    return {
      hasData: true,
      epochSec: epoch,
      hz: hz,
      epochs: epochs,
      coveredEpochs: covered,
      /* ∅ a Σ over NO covered epoch is absent, not 0: `Activity counts 0.0` read as a measured still
         night. The `bodyPosition` posture: null with a named reason. */
      totalCounts: covered ? total : null,
      totalCountsReason: covered ? null : noCoverReason,
      lowCoverageEpochs: nLowCovEpochs,
      constantMagnitudeEpochs: nConstEpochs,
      /* Present only when the sensor-off rule refused an epoch, so every other night keeps its bytes. */
      ...(nOffEpochs ? { sensorOffEpochs: nOffEpochs } : {}),
      /* ── §∅ REFUSE-VS-ANNOTATE (CLAUDE.md §∅, owner ruling 2026-09-17) ──────────────────────
         "A DISCONTINUITY refuses; reduced COVERAGE annotates. The line is whether the window still
         describes ONE continuous stretch of signal."

         `immobileFrac` is a DURATION over the axis: epochs are assigned by
         `Math.floor(relSecOf(...) / epoch)`, a TIME-DERIVED index. A device-clock seam is re-anchored
         upstream, which makes the axis continuous again and therefore makes the discontinuity
         INVISIBLE here — samples either side of the seam land in adjacent epochs as though no time
         passed between them. The fraction over that stretch is not an observation anyone made.
         Measured on ECGDex 2026-09-17: a metric fed SAMPLE indices is immune to this and needs no
         guard; one fed time-derived indices is not. That is the criterion, not "does the node detect
         seams" — see residue `2026-09-17-seam-exposure-is-input-provenance`.

         `movementIndex` is a MAGNITUDE (mean dynamic-g per covered epoch), not a span, so it is left
         published. And the COVERAGE half above is already what §∅ mandates — tri-state `moving`,
         uncovered epochs outside the denominator — so it is deliberately untouched: conforming it
         would be a change with no defect behind it.

         The reason string is `clock-seam` VERBATIM, the spelling PpgDex established (#2600). Never a
         second spelling of one fact. */
      immobileFrac: _seam ? null : covered ? immobile / covered : null,
      ...(_seam ? { immobileFracReason: 'clock-seam' } : !covered && nOffEpochs ? { immobileFracReason: noCoverReason } : {}),
      /* Present only when the rate changed inside the recording: one window length served every epoch. */
      ...(hzScan.lo != null ? { hzRange: { lo: Math.round(hzScan.lo * 100) / 100, hi: Math.round(hzScan.hi * 100) / 100 } } : {}),
      /* The ROWS the box's seams landed on, so a consumer sees WHERE the refusal came from and not
         only that it fired. Present only when a sidecar placed one, so every stream without one
         keeps today's bytes. */
      ...(_recSeams.seamIdx.length ? { recordedSeamSamples: _recSeams.seamIdx } : {}),
      /* Present only when a sidecar reported one, so every stream without one keeps today's bytes.
         The COUNT is published rather than folded away: a denominator that shrank silently is the
         shape §∅ objects to, and a reader can see how much of the night the box called absent. */
      ...(nBlankEpochs ? { blankedEpochs: nBlankEpochs } : {}),
      movementIndex: covered ? total / covered : null,
      /* MET-3 · magnitudes like `movementIndex`, so a seam leaves them published (see above). Each
         is null with the reason `no-covered-epoch` when no epoch passed the floors. */
      meanEnmoG: covSamples ? enmoTot / covSamples : null,
      meanAccG: covSamples ? magTot / covSamples : null,
      madG: madWins ? madTot / madWins : null,
      madWindows: madWins,
      p95EnmoG: p95Enmo,
      accelStatsReason: covSamples ? null : noCoverReason,
      /* MET-7a · the share of judged 30 min blocks that the van Hees criterion calls non-wear. The
         counts beside it name the population and which arm fired. */
      nonwearFrac: nwReason ? null : nwBlocks / nwJudged,
      nonwearBlocks: nwReason ? null : nwBlocks,
      nonwearBlocksJudged: _seam ? null : nwJudged,
      nonwearBlocksBySd: nwReason ? null : nwBySd,
      nonwearBlocksByRange: nwReason ? null : nwByRange,
      nonwearReason: nwReason,
      /* MET-7b · the nonparametric rest-activity set over covered-epoch ENMO; see
         `circadianNonparametric` for the formulas and each refusal. */
      interdailyStability: circ.is,
      intradailyVariability: circ.iv,
      isIvReason: circ.isIvReason,
      l5EnmoG: circ.l5,
      m10EnmoG: circ.m10,
      l5StartMin: circ.l5StartMin,
      m10StartMin: circ.m10StartMin,
      relativeAmplitude: circ.ra,
      l5M10Reason: circ.l5M10Reason,
      circadianValidHours: circ.validHours,
      /* MET-7c · the single-component 24 h cosinor over the same valid hours. */
      cosinorMesorG: circ.mesor,
      cosinorAmplitudeG: circ.amplitude,
      cosinorAcrophaseMin: circ.acrophaseMin,
      cosinorRhythmFrac: circ.rhythmFrac,
      cosinorReason: circ.cosinorReason
    };
  }

  /* MET-7b · THE NONPARAMETRIC REST-ACTIVITY SET (Van Someren et al. 1999, Chronobiol Int 16:505-518,
     doi:10.3109/07420529908998724), with the formulas as Blume et al. 2016 state them for nparACT
     (MethodsX 3:430-435, doi:10.1016/j.mex.2016.05.006). The activity value is the mean ENMO of each
     covered 30 s epoch, so an epoch that `actigraphy` refused never enters.
       IS = n·Σ_h (x̄_h − x̄)² / (p·Σ_i (x_i − x̄)²) over hourly values x_i, p = 24 values per day, x̄_h
            the mean of hour-of-day h. With one value per hour of day IS reads 1 by construction, so IS
            refuses (`fewer-than-two-days`) unless every hour of day holds 2 valid hours or more.
       IV = n·Σ (x_i − x_{i−1})² / ((n − 1)·Σ (x_i − x̄)²). A missing hour breaks a difference, so the
            numerator runs over the m pairs of consecutive valid hours and m takes the place of n − 1.
       L5, M10 = the lowest 5 h and highest 10 h circular window means of the 24 h profile, averaged
            across days. nparACT steps the window by 1 min; this node steps it by one 30 s epoch.
       RA = (M10 − L5) / (M10 + L5).
     An hour is valid when CIRC_MIN_HOUR_SHARE of its 120 epochs are covered. A profile window counts
     when the same share of its bins holds a value. Clock bins come from the floating wall clock `tMs`
     (§🔒), so the set refuses without `t0Ms`. A clock seam moves epochs between hours, so it refuses
     the set, as it refuses `immobileFrac`.

     MET-7c · THE 24 h COSINOR (Cornelissen 2014, Theor Biol Med Model 11:16,
     doi:10.1186/1742-4682-11-16), fitted by least squares to the same valid hourly values, each placed
     at the midpoint of its clock hour. The linear form Y = M + β·cos(2πt/24) + γ·sin(2πt/24) gives
     the MESOR M, the amplitude A = √(β² + γ²) and the acrophase φ = atan2(−γ, β), with β = A·cos φ
     and γ = −A·sin φ as the paper defines them. This node reports φ as the clock minute of the fitted
     peak, (−φ·24/2π mod 24)·60, and the percentage rhythm as a fraction: the share of the hourly
     variance that the fitted wave explains. The fit needs 24 valid hours. A record with no hourly
     variance refuses (`no-variance`); a set of hours that cannot separate the cosine from the sine
     refuses (`singular-fit`). A fit with a zero amplitude reports M and A and refuses the acrophase
     (`no-24h-component`), because a flat wave has no peak. */
  function circadianNonparametric(okEp, seen, enmoSum, t0Ms, nE, epochSec, seam) {
    var out = {
      is: null,
      iv: null,
      isIvReason: null,
      l5: null,
      m10: null,
      l5StartMin: null,
      m10StartMin: null,
      ra: null,
      l5M10Reason: null,
      validHours: null,
      mesor: null,
      amplitude: null,
      acrophaseMin: null,
      rhythmFrac: null,
      cosinorReason: null
    };
    var why = seam ? 'clock-seam' : t0Ms == null ? 'no-wall-clock' : null;
    if (why) {
      out.isIvReason = why;
      out.l5M10Reason = why;
      out.cosinorReason = why;
      return out;
    }
    var CIRC_MIN_HOUR_SHARE = 2 / 3,
      HOUR_MS = 3600000,
      DAY_MS = 86400000,
      epMs = epochSec * 1000;
    var epPerHour = HOUR_MS / epMs,
      nBins = DAY_MS / epMs;
    var h0 = Math.floor(t0Ms / HOUR_MS),
      nH = Math.floor((t0Ms + (nE - 1) * epMs) / HOUR_MS) - h0 + 1;
    var hSum = new Float64Array(nH),
      hN = new Uint32Array(nH),
      bSum = new Float64Array(nBins),
      bN = new Uint32Array(nBins);
    var spanMs = nE * epMs;
    for (var e = 0; e < nE; e++) {
      if (!okEp[e] || !seen[e]) continue;
      var tE = t0Ms + e * epMs,
        v = enmoSum[e] / seen[e];
      var hi = Math.floor(tE / HOUR_MS) - h0;
      hSum[hi] += v;
      hN[hi]++;
      var bi = Math.floor((((tE % DAY_MS) + DAY_MS) % DAY_MS) / epMs);
      bSum[bi] += v;
      bN[bi]++;
    }
    // ── IS and IV over the valid hours ──
    var xs = new Array(nH),
      nValid = 0,
      grand = 0;
    for (var h = 0; h < nH; h++) {
      xs[h] = hN[h] >= CIRC_MIN_HOUR_SHARE * epPerHour ? hSum[h] / hN[h] : null;
      if (xs[h] != null) {
        nValid++;
        grand += xs[h];
      }
    }
    out.validHours = nValid;
    cosinor(xs, h0, nValid, out);
    if (nValid < 24) out.isIvReason = 'span-below-24h';
    else {
      grand /= nValid;
      var ss = 0,
        hodSum = new Float64Array(24),
        hodN = new Uint32Array(24),
        dss = 0,
        m = 0;
      for (h = 0; h < nH; h++) {
        if (xs[h] == null) continue;
        ss += (xs[h] - grand) * (xs[h] - grand);
        var hod = (((h0 + h) % 24) + 24) % 24;
        hodSum[hod] += xs[h];
        hodN[hod]++;
        if (h > 0 && xs[h - 1] != null) {
          dss += (xs[h] - xs[h - 1]) * (xs[h] - xs[h - 1]);
          m++;
        }
      }
      if (!(ss > 0)) out.isIvReason = 'no-variance';
      else {
        out.iv = m > 0 ? (nValid * dss) / (m * ss) : null;
        var twoDays = true,
          bss = 0;
        for (var d = 0; d < 24; d++) {
          if (hodN[d] < 2) twoDays = false;
          else bss += (hodSum[d] / hodN[d] - grand) * (hodSum[d] / hodN[d] - grand);
        }
        if (twoDays) out.is = (nValid * bss) / (24 * ss);
        out.isIvReason = twoDays ? (m > 0 ? null : 'no-consecutive-hours') : 'fewer-than-two-days';
      }
    }
    // ── L5, M10 and RA over the 24 h profile ──
    if (spanMs < DAY_MS) {
      out.l5M10Reason = 'span-below-24h';
      return out;
    }
    function best(winBins, wantMax) {
      var bestV = null,
        bestB = null;
      for (var b0 = 0; b0 < nBins; b0++) {
        var sum = 0,
          cnt = 0;
        for (var k = 0; k < winBins; k++) {
          var b = (b0 + k) % nBins;
          if (bN[b]) {
            sum += bSum[b] / bN[b];
            cnt++;
          }
        }
        if (cnt < CIRC_MIN_HOUR_SHARE * winBins) continue;
        var mean = sum / cnt;
        if (bestV == null || (wantMax ? mean > bestV : mean < bestV)) {
          bestV = mean;
          bestB = b0;
        }
      }
      return bestV == null ? null : { v: bestV, startMin: (bestB * epMs) / 60000 };
    }
    var l5 = best(5 * epPerHour, false),
      m10 = best(10 * epPerHour, true);
    if (!l5 || !m10) {
      out.l5M10Reason = 'no-covered-window';
      return out;
    }
    out.l5 = l5.v;
    out.m10 = m10.v;
    out.l5StartMin = l5.startMin;
    out.m10StartMin = m10.startMin;
    out.ra = m10.v + l5.v > 0 ? (m10.v - l5.v) / (m10.v + l5.v) : null;
    out.l5M10Reason = out.ra == null ? 'no-activity' : null;
    return out;
  }

  /* MET-7c · the least-squares 24 h cosinor over the valid hourly values; the formulas and each
     refusal are in the comment above `circadianNonparametric`. It writes into `out`. */
  function cosinor(xs, h0, nValid, out) {
    if (nValid < 24) {
      out.cosinorReason = 'span-below-24h';
      return;
    }
    var W = (2 * Math.PI) / 24,
      n = 0,
      sx = 0,
      sz = 0,
      sy = 0,
      sxx = 0,
      szz = 0,
      sxz = 0,
      sxy = 0,
      szy = 0,
      syy = 0;
    for (var h = 0; h < xs.length; h++) {
      if (xs[h] == null) continue;
      var tod = ((((h0 + h) % 24) + 24) % 24) + 0.5,
        x = Math.cos(W * tod),
        z = Math.sin(W * tod),
        y = xs[h];
      n++;
      sx += x;
      sz += z;
      sy += y;
      sxx += x * x;
      szz += z * z;
      sxz += x * z;
      sxy += x * y;
      szy += z * y;
      syy += y * y;
    }
    var Sxx = sxx - (sx * sx) / n,
      Szz = szz - (sz * sz) / n,
      Sxz = sxz - (sx * sz) / n,
      Sxy = sxy - (sx * sy) / n,
      Szy = szy - (sz * sy) / n,
      Syy = syy - (sy * sy) / n;
    var det = Sxx * Szz - Sxz * Sxz;
    if (!(Syy > 0)) {
      out.cosinorReason = 'no-variance';
      return;
    }
    if (!(det > 1e-9 * n * n)) {
      out.cosinorReason = 'singular-fit';
      return;
    }
    var beta = (Szz * Sxy - Sxz * Szy) / det,
      gamma = (Sxx * Szy - Sxz * Sxy) / det;
    out.mesor = (sy - beta * sx - gamma * sz) / n;
    out.amplitude = Math.sqrt(beta * beta + gamma * gamma);
    out.rhythmFrac = Math.min(1, Math.max(0, (beta * Sxy + gamma * Szy) / Syy));
    if (!(out.amplitude > 0)) {
      out.cosinorReason = 'no-24h-component';
      return;
    }
    var peakH = -Math.atan2(-gamma, beta) / W;
    out.acrophaseMin = (((peakH % 24) + 24) % 24) * 60;
  }

  /* ════════════════════════════════════════════════════════════════════════
     RESPIRATORY RATE — spectral ridge tracking (MOTIONDEX-RESPIRATORY-RATE-2026-07-21)
     ────────────────────────────────────────────────────────────────────────
     Validated on 49 ACC/CPAP-paired nights / 8,057 epochs of Polar H10 chest ACC against
     ResMed CPAP `Flow.40ms` breath-by-breath reference:
        MAE 1.10 brpm (95% CI 0.96-1.27), 90.8% within 2 brpm, at 100% coverage;
        MAE 0.63 / 97.2% at 70% coverage, i.e. AT the reference's own 0.74 brpm floor.
     These figures used the ridge rate for each window. Since 2026-12-31 a window under RR_PEAK_UNDER_BRPM
     has the rate of the autocorrelation peak, and no comparison with the CPAP flow covers that part.
     The null baseline (predicting the corpus median) scores MAE 1.64 on the same epochs.

     ⚠ RESTATED 2026-09-07, and note WHAT IS NOT RESTATED. The previous figures — 26 nights /
     172 h / 19,193 epochs, MAE 1.01, 91.6% — predate the cross-device alignment fix of #1042,
     whose own commit message records nine of sixteen nights scored against noise; they were
     never reproducible from committed code. The predecessor zero-crossing comparison (MAE 3.59)
     is WITHDRAWN rather than updated: the analysis tool no longer emits that configuration, so
     it could not be reproduced, and carrying a number forward under corrected figures is the
     precise thing the correction refuses to do.

     Design notes, each measured rather than assumed:
       · 3 band-passed acceleration axes. A tilt-ANGLE channel is NOT built: for a
         DC-coupled chest sensor the band-passed raw axis ALREADY IS the gravity-
         reprojection signal scaled by g, so arcsin is near-identity over
         physiological tilt. Measured corr(spectrum(acc-X), spectrum(tilt-1)) = +1.000.
       · Viterbi ridge tracking beats per-epoch peak-picking (MAE 1.18 vs 1.54) —
         respiratory rate is temporally smooth.
       · A time-domain zero-crossing estimate is blended into the spectral likelihood
         (Charlton et al. 2016, Physiol Meas 37(4):610, 314 algorithms: every
         top-ranked algorithm used time-domain breath detection). MAE 1.08 -> 1.02.
     ⚠ POSTURE ROBUSTNESS IS UNTESTED. The validation corpus has gravity-roll IQR
     13.1-17.9 deg — one posture. Do not claim posture robustness anywhere.
     ════════════════════════════════════════════════════════════════════════ */
  // §4.2 — a gap wider than this many NATIVE sample periods is a dropout, not jitter, so every grid
  // point interpolated across it is marked uncovered; a window leaning on more than (1 − MIN) of them
  // is not measured at all. A rate is a measurement of a recording, not of a straight line drawn
  // through the place a recording should have been.
  var RR_ROWS_MIN = 400, // chest rows, under this there is no rate
    RR_GAP_NATIVE_PERIODS = 4,
    RR_MIN_WIN_COVERAGE = 0.8,
    ACT_MIN_EPOCH_COVERAGE = RR_MIN_WIN_COVERAGE;
  /* An epoch count is a sum over samples, so it follows the sample rate: the same night at half the rate
     read half the movement, and fewer epochs passed the `moving` limit of 1.0. Each count is now the mean
     over the epoch's own rows, stated at this rate for a full epoch. A 50 Hz recording keeps its numbers,
     and the limit keeps its meaning. */
  var ACT_REF_HZ = 50;
  /* A share of backward steps at or above this names the row order as the cause when no epoch is covered.
     A clock step moves one row; a shuffled file moves many. */
  var ACT_DISORDER_SHARE = 0.01;
  var RR_FS = 5.0; // Hz — analysis rate after decimation
  var RR_AA_HZ = 0.8 * (RR_FS / 2); // corner of the anti-alias low-pass before the decimation
  // Stamp jitter puts the median step of a 4 rows/s stream on either side of 250 ms by chance, so the
  // rate limit accepts a step up to 2 % longer (255 ms). A slower stream is refused as before.
  var RR_RATE_TOL = 0.02;
  // A record can change its sample rate. The step is read in blocks of this length, and a block whose
  // median step differs by this factor from the stretch before it starts a new stretch.
  var RR_RATE_BLOCK_SEC = 30,
    RR_RATE_BLOCK_STEPS = 16, // fewer steps in a block (a dropout) name no rate, so the stretch goes on
    RR_RATE_CHANGE = 2,
    RR_STRETCH_MARGIN = 400; // rows of the neighbour stretch that the filter starts and ends on
  var RR_BAND_LO = 0.13,
    RR_BAND_HI = 0.5; // respiratory band-pass (Hz)
  var RR_F_LO = 0.1,
    RR_F_HI = 0.6; // rate search band (6–36 brpm)
  var RR_F_STEP = 0.004; // spectral grid (~0.24 brpm)
  var RR_TAPER_F = 0.16,
    RR_TAPER_W = 0.01; // soft spectral high-pass
  var RR_WIN_SEC = 60,
    RR_HOP_SEC = 30;
  var RR_VITERBI_SIGMA = 1.2; // brpm — per-hop rate-change scale
  var RR_CONF_HALF_BINS = 6; // ±6 bins ≈ ±1.4 brpm
  var RR_NFFT = 2048;
  var RR_TD_WEIGHT = 0.3,
    RR_TD_SIGMA = 1.0; // time-domain blend
  /* Corpus-median under-estimate against the CPAP-flow reference: +0.58 brpm,
     consistent on all 26 nights (per-night −0.20..−1.27), and the validation MAE of
     1.01 was measured WITH it applied leave-one-night-out.
     DEFAULT IS ZERO, deliberately. It is SUBJECT-FITTED, and it is a property of real
     breathing measured against `60/median(period)` — a pure sinusoid has no such
     offset, so applying it by default both smuggles one person's constant into every
     other user's data AND breaks the synthetic known-answer test (15 brpm reads 15.7).
     Callers who have re-derived it for their own subject pass `opts.biasBrpm`. */
  var RR_CONF_MIN = 0.28; // abstain below this — abstention is the largest accuracy lever
  /* THE PERIODICITY GATE (board #18968 F7 and F8). The confidence above holds the zero-crossing blend, so it
     measures agreement of the tracker with itself: white noise with no breathing published 97 % of its
     windows, at 18 /min. The gate reads the autocorrelation of the band-passed signal, which no blend
     touches. Two conditions, and a window that fails either has no rate.
     1. The first peak clears RR_PERIOD_MIN. The floor is the p95 of 708 windows of synthetic noise with no
        breathing (white 5 mg and red 2 mg; the larger of the two).
     2. The rate of that peak agrees with the ridge. Below about 9 /min the taper has removed the breathing
        power, and the ridge read 17 to 19 there while the peak read the planted rate.
     NOT MEASURED: the share of real windows that this refuses. Synthetic 15 /min breathing at 5 mg with
     20 % jitter keeps 92 %. `opts.periodMin: 0` turns the gate off, for the run that measures it. */
  var RR_PERIOD_MIN = 0.272,
    RR_PERIOD_AGREE_BRPM = 2,
    RR_PERIOD_SHARE = 1 / 3, // the largest share in 240 noise recordings of 30 min was under this
    /* A SLOW RATE COMES FROM THE PEAK (board #32793). RR_TAPER_F is 9.6 /min, so the soft high-pass cuts the
       slow side of a slow peak and moves the ridge up. Made-up irregular breathing of 8 /min with noise read 1.4 to
       2.0 too high on the ridge, and 0.1 to 0.6 on the autocorrelation peak. From 12 /min up, the ridge stays:
       there the two agree, and at 25 /min the peak reads 0.2 too low. */
    RR_PEAK_UNDER_BRPM = 12,
    RR_RUN_MIN = 14; // 7.5 min of breath with no gap: 1100 red-noise nights of 8 h held one run of 13 and none longer

  /* The windows with a rate, in runs. A window with no rate ends a run, and so does a step between neighbours
     of more than RR_PERIOD_AGREE_BRPM. */
  function respRuns(series) {
    var runs = [],
      prev = null;
    series.forEach(function (w) {
      if (w.brpm != null) {
        if (prev == null || Math.abs(w.brpm - prev) > RR_PERIOD_AGREE_BRPM) runs.push([]);
        runs[runs.length - 1].push(w);
      }
      prev = w.brpm;
    });
    return runs;
  }

  /* THE SLOWER-PERIOD GATE (board #19971). Slow breathing that is not a sine has a second harmonic. The band-pass
     removes the breath and keeps the harmonic, so the ridge and the autocorrelation peak agree on two times
     the true rate: 6 /min read 12. This gate reads the signal from RR_WIDE_LO up. When the autocorrelation at two
     periods is higher than at one period by more than the margin, the breath has two of these periods, and
     the window has no rate. A third harmonic gives three times the rate (6 /min read 18), and the third-period
     test below reads that case.
     Margin: synthetic breathing at 11 to 28 /min, with jitter, drift and unequal breath depth, gave 0.48 or
     less. Breathing at 6 and 7 /min that read as double gave 0.88 or more in 95 % of its windows. */
  var RR_WIDE_LO = 0.08, // Hz
    RR_SLOWER_MARGIN = 0.6,
    RR_THIRD_SHARE = 0.05,
    RR_THIRD_DROP = 0.5;

  // Butterworth SOS via bilinear transform (order must be even).
  function butterSOS(order, fcHz, fsHz, type) {
    var w = Math.tan((Math.PI * fcHz) / fsHz);
    var sos = [],
      k,
      nSec = order >> 1;
    for (k = 0; k < nSec; k++) {
      var theta = (Math.PI * (2 * k + 1)) / (2 * order);
      var sinT = 2 * Math.sin(theta);
      if (sinT === 0) sinT = 1e-9;
      var alpha = w * sinT;
      var d = 1 + alpha + w * w;
      var b0, b1, b2;
      if (type === 'low') {
        b0 = (w * w) / d;
        b1 = 2 * b0;
        b2 = b0;
      } else {
        b0 = 1 / d;
        b1 = -2 * b0;
        b2 = b0;
      }
      sos.push([b0, b1, b2, 1, (2 * (w * w - 1)) / d, (1 - alpha + w * w) / d]);
    }
    return sos;
  }

  function sosfilt(x, sos) {
    var n = x.length,
      s,
      i,
      out = new Float64Array(n);
    for (i = 0; i < n; i++) out[i] = x[i];
    for (s = 0; s < sos.length; s++) {
      var b0 = sos[s][0],
        b1 = sos[s][1],
        b2 = sos[s][2],
        a1 = sos[s][4],
        a2 = sos[s][5];
      var z1 = 0,
        z2 = 0;
      for (i = 0; i < n; i++) {
        var xi = out[i];
        var y = b0 * xi + z1;
        z1 = b1 * xi - a1 * y + z2;
        z2 = b2 * xi - a2 * y;
        out[i] = y;
      }
    }
    return out;
  }

  function revArr(a) {
    var n = a.length,
      o = new Float64Array(n),
      i;
    for (i = 0; i < n; i++) o[i] = a[n - 1 - i];
    return o;
  }

  // Zero-phase forward–backward filtering with odd reflection padding.
  function sosfiltfilt(x, sos) {
    var n = x.length;
    if (n < 8) return Float64Array.from(x);
    var pad = Math.min(n - 1, 6 * sos.length + 1);
    var ext = new Float64Array(n + 2 * pad),
      i;
    for (i = 0; i < pad; i++) ext[i] = 2 * x[0] - x[pad - i];
    for (i = 0; i < n; i++) ext[pad + i] = x[i];
    for (i = 0; i < pad; i++) ext[pad + n + i] = 2 * x[n - 1] - x[n - 2 - i];
    var y = revArr(sosfilt(revArr(sosfilt(ext, sos)), sos));
    return y.subarray(pad, pad + n);
  }

  // In-place radix-2 complex FFT.
  function fftR2(re, im) {
    var n = re.length,
      i,
      j = 0,
      k,
      t;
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
    for (var len = 2; len <= n; len <<= 1) {
      var ang = (-2 * Math.PI) / len,
        wr = Math.cos(ang),
        wi = Math.sin(ang);
      var half = len >> 1;
      for (i = 0; i < n; i += len) {
        var cr = 1,
          ci = 0;
        for (k = 0; k < half; k++) {
          var ar = re[i + k],
            ai = im[i + k];
          var br = re[i + k + half] * cr - im[i + k + half] * ci;
          var bi = re[i + k + half] * ci + im[i + k + half] * cr;
          re[i + k] = ar + br;
          im[i + k] = ai + bi;
          re[i + k + half] = ar - br;
          im[i + k + half] = ai - bi;
          var ncr = cr * wr - ci * wi;
          ci = cr * wi + ci * wr;
          cr = ncr;
        }
      }
    }
  }

  /* THE STRETCHES OF ONE RATE (row 2026-12-23-a-short-fast-part-removes-the-slower-hours-of-the-breathing-rate).
     One step for the record removed each hour that was more than four times slower than the median row, and
     the filter designed for the fast part removed the breath from it. → [{ a, b, step }], rows a..b-1.
     A record with one rate gives one stretch, and its step is the median of the whole stream. */
  function respRateStretches(tSec, d, dm) {
    var n = tSec.length,
      cuts = [0],
      cur = NaN,
      a = 1;
    for (var i = 2; i <= n; i++) {
      if (i < n && Math.floor((tSec[i] - tSec[0]) / RR_RATE_BLOCK_SEC) === Math.floor((tSec[a] - tSec[0]) / RR_RATE_BLOCK_SEC)) continue;
      if (i - a >= RR_RATE_BLOCK_STEPS) {
        var step = medianOfNight(d.subarray(a - 1, i - 1));
        if (step > 0) {
          if (step >= cur * RR_RATE_CHANGE || step <= cur / RR_RATE_CHANGE) {
            cuts.push(a);
            cur = step;
          } else if (!isFinite(cur)) cur = step;
        }
      }
      a = i;
    }
    if (cuts.length === 1) return [{ a: 0, b: n, step: dm }];
    return cuts.map(function (c, j) {
      var e = j + 1 < cuts.length ? cuts[j + 1] : n;
      return { a: c, b: e, step: medianOfNight(d.subarray(Math.max(0, c - 1), e - 1)) };
    });
  }

  // Resample the chest stream onto a uniform RR_FS grid, anti-aliased at the NATIVE rate.
  // The native rate is MEASURED (median inter-sample interval), never assumed: the H10 ACC
  // runs ~25.3–25.4 Hz on 49/50 corpus nights but 202.9 Hz on one, and the Verity ~25.8 Hz.
  // → { xyz, fsNative, t0Sec, covered }, or { reason } when there is no grid to resample onto.
  function respResample(allRows, unit, t0Ms, baseMs) {
    /* A ROW WITH NO STAMP HAS NO PLACE ON THE GRID, SO IT IS LEFT OUT (board #20271). One such row used to
       remove the rate of the whole night. A long block of them leaves a hole between two stamped rows, and
       the coverage mask below marks that hole as it marks a sensor that was off. */
    var rows = [],
      stamps = [],
      at = [],
      i;
    for (i = 0; i < allRows.length; i++) {
      var ts = relSecOf(allRows[i], t0Ms, baseMs);
      if (ts == null || !isFinite(ts)) continue;
      rows.push(allRows[i]);
      stamps.push(ts);
      at.push(i);
    }
    var n = rows.length,
      absent = allRows.length - n;
    if (absent && n < RR_ROWS_MIN) return { reason: 'chest-stamps-absent' };
    var tSec = Float64Array.from(stamps);
    /* THE STEP IS THE MEDIAN OF THE WHOLE STREAM, not of its first 4000 rows. A slow start of 20 min refused
       an hour that followed at 25 rows per second (board #20812). This median decides only if the record has a
       rate at all; the mask and the filter below take the step of each stretch. */
    var d = new Float64Array(Math.max(0, n - 1)),
      dRow = new Float64Array(d.length); // the step per ROW: the stamps left out between two stamped rows count
    for (i = 1; i < n; i++) {
      d[i - 1] = tSec[i] - tSec[i - 1];
      dRow[i - 1] = d[i - 1] / (at[i] - at[i - 1]);
    }
    var dm = medianOfNight(d);
    if (!isFinite(dm) || dm <= 0) return { reason: 'chest-stamps-not-increasing' };
    var fsNative = 1 / dm;
    /* The corner of the anti-alias filter must not pass half the native rate. Above it the filter folds the
       band: 1 or 2 rows in each second read a breath of 15 /min as 30 (board #20307). */
    var fsLimit = (2 * RR_AA_HZ) / (1 + RR_RATE_TOL);
    if (fsNative < fsLimit) {
      // The absent stamps are the cause only when the rate of ALL the rows is high enough.
      return { reason: absent && 1 / medianOfNight(dRow) >= fsLimit ? 'chest-stamps-absent' : 'chest-rate-too-low' };
    }
    var dur = tSec[n - 1] - tSec[0];
    var nOut = Math.floor(dur * RR_FS) + 1;
    if (nOut < 64) return { reason: 'span-shorter-than-window' };
    /* COVERAGE MASK (DEEP-AUDIT-III §4.2). The interpolation below fills every grid point from the
       two nearest real samples, so a multi-minute sensor-off hole becomes a smooth synthetic LINE
       rather than a hole — and `respWindowSpectrum` normalises in-band power to sum 1, discarding
       amplitude, the only cue that separates "no signal" from "signal". The result was a confident
       breathing rate measured across epochs where the strap was not recording (73 of 80 sensor-off
       windows returned a brpm at conf up to 0.882). Mark any grid point whose bracketing real
       samples are further apart than a few native periods as NOT covered; `respiratoryRate` then
       refuses to measure a window that leans on them. */
    var covered = new Uint8Array(nOut);
    var stretches = respRateStretches(tSec, d, dm);
    // A stretch under the limit of the filter has no covered point. The step from row p to row p + 1 is of
    // the stretch that holds row p + 1.
    var gapMax = stretches.map(function (s) {
      return 1 / s.step < fsLimit ? 0 : RR_GAP_NATIVE_PERIODS * s.step;
    });
    var pc = 0,
      sc = 0;
    for (var kc = 0; kc < nOut; kc++) {
      var tc = tSec[0] + kc / RR_FS;
      while (pc < n - 2 && tSec[pc + 1] < tc) pc++;
      while (sc < stretches.length - 1 && pc + 1 >= stretches[sc].b) sc++;
      covered[kc] = tSec[pc + 1] - tSec[pc] <= gapMax[sc] ? 1 : 0;
    }
    /* ∅ THE SAME REFUSAL, REACHED BY THE SIDECAR INSTEAD OF BY A GAP. A blanked run KEEPS its rows —
       a NaN there would delete the ROW and turn an absence of VALUE into an absence of TIME — so the
       inter-sample rule above cannot see one: the stamps march on at the native period across a span
       the device never measured. `parseSensorXYZ` hangs the `…_ACCRUNS.txt` spans on the row array as
       `_blankSpans` ({ t0Ms, t1Ms } absolute, one row per channel, so several may overlap). A grid
       point that leans on a blanked sample is NOT covered, exactly as a sensor-off hole is not.
       Spans merge first: the cursor walk below is only correct over disjoint intervals, and the
       writer emits one row per CHANNEL, so x/y/z spans of one event arrive overlapping. */
    var _bsRaw = allRows._blankSpans;
    if (_bsRaw && _bsRaw.length) {
      var _bs = [];
      for (var bq = 0; bq < _bsRaw.length; bq++) {
        var _b = _bsRaw[bq];
        if (!_b || !isFinite(_b.t0Ms) || !isFinite(_b.t1Ms) || _b.t1Ms < _b.t0Ms) continue;
        _bs.push({ t0Ms: _b.t0Ms, t1Ms: _b.t1Ms });
      }
      _bs.sort(function (a, b) {
        return a.t0Ms - b.t0Ms;
      });
      var _merged = [];
      for (var bm = 0; bm < _bs.length; bm++) {
        var _last = _merged.length ? _merged[_merged.length - 1] : null;
        if (_last && _bs[bm].t0Ms <= _last.t1Ms) _last.t1Ms = Math.max(_last.t1Ms, _bs[bm].t1Ms);
        else _merged.push(_bs[bm]);
      }
      var _bi = 0;
      for (i = 0; i < n && _bi < _merged.length; i++) {
        var _rm = rows[i].tMs;
        if (_rm == null || !isFinite(_rm)) continue;
        while (_bi < _merged.length && _merged[_bi].t1Ms < _rm) _bi++;
        if (_bi >= _merged.length || _rm < _merged[_bi].t0Ms) continue;
        /* the two grid points that bracket this sample both interpolate THROUGH it */
        var _k = Math.floor((tSec[i] - tSec[0]) * RR_FS);
        if (_k >= 0 && _k < nOut) covered[_k] = 0;
        if (_k + 1 >= 0 && _k + 1 < nOut) covered[_k + 1] = 0;
      }
    }
    // Below 2 × the corner the tan() pre-warp changes sign and the filter gives a wrong rate, so a rate
    // inside the tolerance gets the filter of a stream at exactly the limit.
    var aa = stretches.map(function (s) {
      return butterSOS(6, RR_AA_HZ, Math.max(1 / s.step, 2 * RR_AA_HZ), 'low');
    });
    var axes = ['x', 'y', 'z'],
      out = [];
    for (var a = 0; a < 3; a++) {
      var raw = new Float64Array(n);
      for (i = 0; i < n; i++) raw[i] = toG(rows[i][axes[a]], unit);
      var f = new Float64Array(n);
      for (var si = 0; si < stretches.length; si++) {
        var st = stretches[si],
          from = Math.max(0, st.a - RR_STRETCH_MARGIN),
          part = sosfiltfilt(raw.subarray(from, Math.min(n, st.b + RR_STRETCH_MARGIN)), aa[si]);
        f.set(part.subarray(st.a - from, st.b - from), st.a);
      }
      var col = new Float64Array(nOut),
        p = 0;
      for (var k = 0; k < nOut; k++) {
        var tt = tSec[0] + k / RR_FS;
        while (p < n - 2 && tSec[p + 1] < tt) p++;
        var ta = tSec[p],
          tb = tSec[p + 1],
          u = 0;
        if (tb > ta) u = (tt - ta) / (tb - ta);
        col[k] = f[p] * (1 - u) + f[p + 1] * u;
      }
      out.push(col);
    }
    return { xyz: out, fsNative: fsNative, t0Sec: tSec[0], covered: covered };
  }

  function respBandpass(x) {
    var lp = sosfiltfilt(x, butterSOS(4, RR_BAND_HI, RR_FS, 'low'));
    return sosfiltfilt(lp, butterSOS(4, RR_BAND_LO, RR_FS, 'high'));
  }

  // Positive-going zero crossings with a refractory period → brpm.
  function respZeroCross(x, i0, nWin) {
    var mu = 0,
      i;
    for (i = 0; i < nWin; i++) mu += x[i0 + i];
    mu /= nWin;
    var refractory = 1 / RR_F_HI,
      last = -1e9,
      count = 0;
    for (i = 1; i < nWin; i++) {
      if (x[i0 + i - 1] - mu <= 0 && x[i0 + i] - mu > 0) {
        var t = i / RR_FS;
        if (t - last >= refractory) {
          count++;
          last = t;
        }
      }
    }
    return count / (nWin / RR_FS / 60);
  }

  function respGrid() {
    var g = [];
    for (var f = RR_F_LO; f <= RR_F_HI + 1e-9; f += RR_F_STEP) g.push(f);
    return g;
  }

  // One window → a normalised in-band likelihood over the rate grid.
  function respWindowSpectrum(chans, i0, nWin, grid, hann) {
    var F = grid.length,
      S = new Float64Array(F),
      c,
      i,
      k;
    var re = new Float64Array(RR_NFFT),
      im = new Float64Array(RR_NFFT);
    var df = RR_FS / RR_NFFT;
    for (c = 0; c < chans.length; c++) {
      var x = chans[c],
        mu = 0;
      for (i = 0; i < nWin; i++) mu += x[i0 + i];
      mu /= nWin;
      var sd = 0;
      for (i = 0; i < nWin; i++) {
        var v = x[i0 + i] - mu;
        sd += v * v;
      }
      if (sd < 1e-24) continue;
      for (i = 0; i < RR_NFFT; i++) {
        re[i] = 0;
        im[i] = 0;
      }
      for (i = 0; i < nWin; i++) re[i] = (x[i0 + i] - mu) * hann[i];
      fftR2(re, im);
      var tmp = new Float64Array(F),
        sum = 0;
      for (k = 0; k < F; k++) {
        var pos = grid[k] / df,
          j = Math.floor(pos),
          u = pos - j;
        if (j < 0 || j + 1 >= RR_NFFT / 2) continue;
        var p0 = re[j] * re[j] + im[j] * im[j];
        var p1 = re[j + 1] * re[j + 1] + im[j + 1] * im[j + 1];
        tmp[k] = p0 * (1 - u) + p1 * u;
        sum += tmp[k];
      }
      if (sum <= 0) continue;
      for (k = 0; k < F; k++) S[k] += tmp[k] / sum;
    }
    // soft spectral high-pass — removes the sub-respiratory 1/f tail that otherwise
    // drags the peak onto the low band edge (the predecessor's dominant failure)
    var tot = 0;
    for (k = 0; k < F; k++) {
      S[k] *= 1 / (1 + Math.exp(-(grid[k] - RR_TAPER_F) / RR_TAPER_W));
      tot += S[k];
    }
    if (tot > 0) for (k = 0; k < F; k++) S[k] /= tot;
    // blend the time-domain estimate in as a Gaussian likelihood bump
    var zs = [];
    for (c = 0; c < chans.length; c++) {
      var z = respZeroCross(chans[c], i0, nWin);
      if (z >= 6 && z <= 36) zs.push(z);
    }
    if (zs.length) {
      zs.sort(function (p, q) {
        return p - q;
      });
      var med = zs[zs.length >> 1],
        bsum = 0;
      var bump = new Float64Array(F);
      for (k = 0; k < F; k++) {
        var dd = grid[k] * 60 - med;
        bump[k] = Math.exp(-(dd * dd) / (2 * RR_TD_SIGMA * RR_TD_SIGMA));
        bsum += bump[k];
      }
      if (bsum > 0) {
        tot = 0;
        for (k = 0; k < F; k++) {
          S[k] = (1 - RR_TD_WEIGHT) * S[k] + RR_TD_WEIGHT * (bump[k] / bsum);
          tot += S[k];
        }
        if (tot > 0) for (k = 0; k < F; k++) S[k] /= tot;
      }
    }
    return S;
  }

  // Autocorrelation of one window over lags 0 to `hi` + 1. The three axes add by power, so the axis that breathes leads.
  function respAutocorr(chans, i0, nWin, hi) {
    var r = new Float64Array(hi + 2),
      L,
      i;
    for (var c = 0; c < chans.length; c++) {
      /* A turn in bed is a step of up to 2 g, and its transient outweighs a minute of breathing. Each sample
         is held to 2 times the median size, which no sine reaches (its peak is 1.41 times). */
      var x = chans[c].slice(i0, i0 + nWin),
        cap = 2 * median(Array.from(x, Math.abs)),
        mu = 0;
      for (i = 0; i < nWin; i++) mu += x[i] = Math.max(-cap, Math.min(cap, x[i]));
      mu /= nWin;
      for (L = 0; L < r.length; L++) {
        var acc = 0;
        for (i = 0; i < nWin - L; i++) acc += (x[i] - mu) * (x[i + L] - mu);
        r[L] += acc / (nWin - L);
      }
    }
    return r;
  }

  // First peak of the autocorrelation of one window, over lags of 36 to 6 /min → { height, brpm }. Height 0 means no peak.
  function respPeriodicity(chans, i0, nWin) {
    var lo = Math.floor((60 * RR_FS) / 36),
      hi = Math.ceil((60 * RR_FS) / 6),
      L;
    var r = respAutocorr(chans, i0, nWin, hi);
    if (!(r[0] > 0)) return { height: 0, brpm: null };
    // past the first zero crossing: before it, the curve only falls away from lag 0
    for (L = 1; L <= hi && r[L] > 0; L++);
    for (L = Math.max(L, lo); L <= hi; L++) {
      if (r[L] > 0 && r[L] >= r[L - 1] && r[L] > r[L + 1]) {
        var d = r[L - 1] - 2 * r[L] + r[L + 1];
        return { height: r[L] / r[0], brpm: (60 * RR_FS) / (L + (d ? (0.5 * (r[L - 1] - r[L + 1])) / d : 0)) };
      }
    }
    return { height: 0, brpm: null };
  }

  // How much better the signal repeats after two periods of `brpm` than after one, as a share of its power.
  function respSlowerExcess(wide, i0, nWin, brpm) {
    var L = Math.round((60 * RR_FS) / brpm);
    var r = respAutocorr(wide, i0, nWin, 2 * L);
    return r[0] > 0 ? (r[2 * L] - r[L]) / r[0] : 0;
  }

  /* THE THIRD-PERIOD TEST (board #20264 finding 5). A slow breath whose third harmonic leads reads at three times
     its rate: 6 /min read 18. Its share of the power does not show it, because a large harmonic also keeps the
     value after one period high. So the test asks two things of the gain after three periods over one period:
     more than RR_THIRD_SHARE of the power, and more than RR_THIRD_DROP of the drop after one period.
     Limits: synthetic breathing at 11 to 28 /min with jitter, unequal depth, drift, noise of 1 to 6 mg and a
     second or third harmonic up to 100 % gave 1 of 1150 windows over 0.04 and 0.3, and none over 0.04 and 0.5.
     Breathing at 5 to 9 /min with a third harmonic of 50 to 300 % passed 0.05 and 0.5 in about 7 of 10 windows. */
  function respThirdPeriod(wide, i0, nWin, brpm) {
    var L = Math.round((60 * RR_FS) / brpm);
    var r = respAutocorr(wide, i0, nWin, 3 * L);
    var gain = r[3 * L] - r[L];
    return r[0] > 0 && gain > RR_THIRD_SHARE * r[0] && gain > RR_THIRD_DROP * (r[0] - r[L]);
  }

  // Viterbi ridge track: maximise Σ log S[t,f] − (Δbrpm)²/(2σ²).
  function respViterbi(specs, grid, bias) {
    var W = specs.length,
      F = grid.length,
      t,
      i,
      j;
    var brpm = new Float64Array(F);
    for (i = 0; i < F; i++) brpm[i] = grid[i] * 60;
    var dp = new Float64Array(F),
      ndp = new Float64Array(F),
      bp = [];
    for (i = 0; i < F; i++) dp[i] = Math.log(Math.max(specs[0][i], 1e-6));
    var inv = 1 / (2 * RR_VITERBI_SIGMA * RR_VITERBI_SIGMA);
    for (t = 1; t < W; t++) {
      var row = new Int32Array(F);
      for (i = 0; i < F; i++) {
        var bestV = -Infinity,
          bestJ = 0;
        for (j = 0; j < F; j++) {
          var d = brpm[i] - brpm[j];
          var v = dp[j] - d * d * inv;
          if (v > bestV) {
            bestV = v;
            bestJ = j;
          }
        }
        ndp[i] = Math.log(Math.max(specs[t][i], 1e-6)) + bestV;
        row[i] = bestJ;
      }
      bp.push(row);
      for (i = 0; i < F; i++) dp[i] = ndp[i];
    }
    var path = new Int32Array(W),
      best = 0;
    for (i = 1; i < F; i++) if (dp[i] > dp[best]) best = i;
    path[W - 1] = best;
    for (t = W - 1; t > 0; t--) path[t - 1] = bp[t - 1][path[t]];
    var rr = [],
      conf = [];
    for (t = 0; t < W; t++) {
      var p = path[t],
        s = 0;
      var lo = Math.max(0, p - RR_CONF_HALF_BINS),
        hi = Math.min(F - 1, p + RR_CONF_HALF_BINS);
      for (i = lo; i <= hi; i++) s += specs[t][i];
      rr.push(brpm[p] + bias);
      conf.push(s);
    }
    return { rr: rr, conf: conf };
  }

  // the rates of the windows that have one
  function respGiven(series) {
    return series
      .filter(function (w) {
        return w.brpm != null;
      })
      .map(function (w) {
        return w.brpm;
      });
  }

  /* Per-epoch respiratory rate from the chest ACC.
     → { hasData, epochSec, series:[{tMs,brpm|null,conf}], medianBrpm, coverage, method } */
  function respiratoryRate(chestRows, t0Ms, unit, opts) {
    opts = opts || {};
    var bias = 0;
    if (typeof opts.biasBrpm === 'number' && isFinite(opts.biasBrpm)) bias = opts.biasBrpm;
    var confMin = RR_CONF_MIN;
    if (typeof opts.confMin === 'number' && isFinite(opts.confMin)) confMin = opts.confMin;
    var periodMin = RR_PERIOD_MIN;
    if (typeof opts.periodMin === 'number' && isFinite(opts.periodMin)) periodMin = opts.periodMin;
    if (!chestRows || chestRows.length < RR_ROWS_MIN) return { hasData: false, reason: 'too-few-chest-rows' };
    if (_counterLost(chestRows)) return { hasData: false, reason: 'counter-lost-time', medianBrpm: null, series: [], coverage: null, windowsTotal: 0, windowsUncovered: 0, method: null };
    /* §∅ — THE TRACKER'S PRIOR IS NOT A RATE, AT THIS LAYER EITHER. `respWindowSpectrum` returns a
       degenerate spectrum for a flat chest stream, the coverage mask calls that window RECORDED, and
       `respViterbi`'s transition prior then supplies a self-consistent ridge whose confidence clears
       `confMin`. Row `2026-11-08-...-19-on-a-constant-signal` put the abstention at the SUMMARY and
       left the tracker alone, which is right for `compute()` and the export — and leaves THIS
       function fabricating for every other caller. `MOTIONDSP.respiratoryRate` is on the public API
       surface and `resp-acc-analysis-app.js` calls it as the shipped estimator; measured on a still
       chest it answered 9.6 br/min at confidence 0.751. So the criterion moves DOWN to the one
       layer every caller crosses, and the summary now reads the same copy of it. The summary passes
       its measure in, so no stream is banded twice. */
    if (unit) {
      var em = opts.effortMeasure || chestEffortMeasure(chestRows, t0Ms, null, unit);
      if (chestEffortAbsent(em)) return { hasData: false, reason: 'no-respiratory-effort', medianBrpm: null, series: [], coverage: null, windowsTotal: 0, windowsUncovered: 0, method: null };
    }
    var baseMs = streamBaseMs(chestRows);
    var rs = respResample(chestRows, unit, t0Ms, baseMs);
    if (rs.reason) return { hasData: false, reason: rs.reason };
    var chans = [respBandpass(rs.xyz[0]), respBandpass(rs.xyz[1]), respBandpass(rs.xyz[2])];
    // the slower-period gate runs only behind the periodicity gate, so one option turns both off
    var wide =
      periodMin > 0
        ? rs.xyz.map(function (x) {
            return sosfiltfilt(sosfiltfilt(x, butterSOS(4, RR_BAND_HI, RR_FS, 'low')), butterSOS(2, RR_WIDE_LO, RR_FS, 'high'));
          })
        : null;
    var grid = respGrid();
    var nWin = Math.round(RR_WIN_SEC * RR_FS),
      hop = Math.round(RR_HOP_SEC * RR_FS);
    var N = rs.xyz[0].length;
    if (N < nWin) return { hasData: false, reason: 'span-shorter-than-window' };
    var hann = new Float64Array(nWin);
    for (var i = 0; i < nWin; i++) hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (nWin - 1));
    var specs = [],
      starts = [],
      winCov = [];
    var covMask = rs.covered;
    for (var s = 0; s + nWin <= N; s += hop) {
      var cov = 1;
      if (covMask) {
        var c1 = 0;
        for (var q = 0; q < nWin; q++) c1 += covMask[s + q];
        cov = c1 / nWin;
      }
      winCov.push(cov);
      if (cov < RR_MIN_WIN_COVERAGE) {
        /* NO EVIDENCE — a UNIFORM likelihood, not the spectrum of the interpolated line. `respViterbi`
           is a GLOBAL ridge track, so a fabricated ridge does not merely mis-measure its own window,
           it steers the track through CLEAN ones too. A flat likelihood contributes nothing and lets
           the transition prior carry the state across the hole, which is what "we did not observe
           this" should look like to a tracker. */
        var flat = new Float64Array(grid.length),
          fv = 1 / grid.length;
        for (var q2 = 0; q2 < grid.length; q2++) flat[q2] = fv;
        specs.push(flat);
      } else specs.push(respWindowSpectrum(chans, s, nWin, grid, hann));
      starts.push(s);
    }
    if (!specs.length) return { hasData: false, reason: 'no-windows' };
    var v = respViterbi(specs, grid, bias);
    var series = [],
      kept = [],
      peaks = [], // the autocorrelation peak of each window with a rate, without the caller's bias
      nUncovered = 0,
      nAperiodic = 0,
      nSlower = 0;
    for (i = 0; i < v.rr.length; i++) {
      var tEp = null;
      if (t0Ms != null) tEp = t0Ms + Math.round((rs.t0Sec + starts[i] / RR_FS) * 1000);
      var brpm = null;
      // TRI-STATE: a rate, no-rate-but-recording, or NOT RECORDING. The third is `covered:false`,
      // and it leaves the coverage DENOMINATOR below — a sensor that was off is not a sensor that
      // failed to produce a rate.
      var covOk = winCov[i] >= RR_MIN_WIN_COVERAGE;
      if (!covOk) nUncovered++;
      var why = null;
      peaks.push(null);
      if (covOk && v.conf[i] >= confMin) {
        // the ridge without the caller's bias, because the peak carries none
        var per = periodMin > 0 ? respPeriodicity(chans, starts[i], nWin) : null;
        if (per && !(per.height > periodMin && Math.abs(per.brpm - (v.rr[i] - bias)) <= RR_PERIOD_AGREE_BRPM)) why = 'no-periodicity';
        else if (per && (respSlowerExcess(wide, starts[i], nWin, per.brpm) > RR_SLOWER_MARGIN || respThirdPeriod(wide, starts[i], nWin, per.brpm))) why = 'slower-period';
        if (why === 'no-periodicity') nAperiodic++;
        else if (why) nSlower++;
        else {
          brpm = Math.round(v.rr[i] * 10) / 10;
          kept.push(brpm);
          if (per) peaks[i] = per.brpm;
        }
      }
      /* ∅ a window that was not recorded has NO confidence, and 0 is a measured one: the tracker's
         weakest answer over a signal it saw (Muse hunt C-F12). `covered:false` names the absence. */
      series.push({ tMs: tEp, brpm: brpm, conf: covOk ? Math.round(v.conf[i] * 1e3) / 1e3 : null, covered: covOk, ...(why ? { reason: why } : {}) });
    }
    /* ONE LUCKY WINDOW IS NOT A NIGHT. The floor lets 6 to 10 % of noise windows pass when the signal is on
       one axis, so 97 % of such recordings held one window or more and published its rate as the rate of
       the night. A window keeps its rate in one of two cases (Tern ruling #20132):
       1. more than RR_PERIOD_SHARE of the judged windows pass;
       2. it is in a run of RR_RUN_MIN or more passing windows, and neighbours in the run differ by
          RR_PERIOD_AGREE_BRPM or less. Breathing in a small part of a recording is reduced coverage, and
          reduced coverage annotates.
       A window that passed in neither case cannot be told from the noise that passes. */
    var nWithheld = 0;
    if (periodMin > 0 && kept.length && kept.length <= RR_PERIOD_SHARE * (kept.length + nAperiodic + nSlower)) {
      kept = [];
      respRuns(series).forEach(function (run) {
        run.forEach(function (w) {
          if (run.length >= RR_RUN_MIN) return kept.push(w.brpm);
          w.brpm = null;
          w.reason = 'no-periodicity';
          nWithheld++;
        });
      });
      nAperiodic += nWithheld;
    }
    /* The rule above reads the ridge rates, so a slow night keeps the windows that it kept before. Only then
       a window whose PEAK is under RR_PEAK_UNDER_BRPM takes the rate of its peak, with the caller's bias. The
       peak chooses, because the ridge is the value with the error. With `periodMin: 0` there is no peak, so
       that road keeps the ridge.
       `conf` stays the share of the spectrum within 1.4 /min of the RIDGE. It says how clear the ridge is,
       and a rate from the peak can lie outside that band. */
    series.forEach(function (w, k) {
      if (w.brpm != null && peaks[k] != null && peaks[k] < RR_PEAK_UNDER_BRPM) w.brpm = Math.round((peaks[k] + bias) * 10) / 10;
    });
    kept = respGiven(series);
    var med = null;
    if (kept.length) med = median(kept);
    var recordedWindows = series.length - nUncovered;
    /* The token of an estimator that ran and kept no window. The larger count names it. With neither count, each
       recorded window was under the confidence floor.
       ∅ The share rule above has no token of its own (Tern #20271): a withheld window cannot be told
       from noise. Its count, `windowsWithheld`, travels to the export beside the token, so a reader can
       name the rule. The token stays the larger count: a slow breath whose third harmonic leads gives
       withheld windows too, and `slower-period` is then the true cause. */
    var noRate = null;
    if (!kept.length) {
      if (recordedWindows === 0) noRate = 'no-recorded-window';
      else noRate = nSlower > nAperiodic ? 'slower-period' : nAperiodic ? 'no-periodicity' : 'low-confidence';
    }
    return {
      hasData: kept.length > 0,
      ...(noRate ? { reason: noRate } : {}),
      epochSec: RR_HOP_SEC,
      series: series,
      medianBrpm: med == null ? null : Math.round(med * 10) / 10,
      // Denominator = windows the sensor was actually RECORDING for. Counting sensor-off windows here
      // would let a strap that came off improve the score it is supposed to lower (class 3a).
      /* §∅ ZERO OF ZERO IS NOT A COVERAGE OF ZERO. When no window was RECORDING, `kept / 0` is not a
         measurement and 0 reads as "not one window produced a rate" — a claim about windows nothing
         assessed. Measured on a chest stream with 20 s of data, a 600 s hole and 20 s more: 19
         windows, all uncovered, and `coverage: 0` published beside `medianBrpm: null`. Null, with
         the node's own reason token so a consumer cannot read it as a measured zero. */
      coverage: recordedWindows > 0 ? kept.length / recordedWindows : null,
      coverageReason: recordedWindows > 0 ? null : 'no-recorded-window',
      windowsUncovered: nUncovered,
      windowsAperiodic: nAperiodic,
      windowsSlower: nSlower, // the breath has two of the periods that the tracker followed
      windowsWithheld: nWithheld, // passed the floor, in a recording where too few did and in no run
      windowsTotal: series.length,
      biasApplied: bias,
      method: 'acc-spectral-viterbi'
    };
  }

  // ════════════════════════════════════════════════════════════════════════
  //  RESPIRATORY EFFORT — chest-ACC thoraco-abdominal effort (Ryser et al. 2022 [R22])
  //  band-limit ~0.1–0.6 Hz (remove <0.1 Hz gravity/drift via two 8 s MAs, remove
  //  >0.6 Hz cardiac/motion via a zero-phase low-pass), count breaths on the residual.
  // ════════════════════════════════════════════════════════════════════════
  // effort-series contract (predesigned for the Integrator apnea-typing fusion, §1.1):
  var EFFORT_CAD_SEC = 10; // epoch cadence (s) — fine enough to resolve a single ~10–30 s desat window
  /* THE EFFORT BAND IS FLAT (board #18968 F9). The cardiac filter was a 1.5 s moving average, which is not
     flat: a 10 mg chest motion read 8.1 mg at 8 /min, 4.8 at 15, 3.1 at 25 and 0.7 at 36, so one motion was
     "effort" in slow breathing and "no effort" in fast breathing. The drift filter is two moving averages, not
     an infinite filter, because a posture step then ends after EFFORT_DRIFT_SEC and cannot fill a pause. */
  var EFFORT_DRIFT_SEC = 8,
    EFFORT_LP_HZ = 0.8;
  /* RMS threshold (g) for effort PRESENT vs flat — experimental, uncalibrated (Ryser'22 scale).
     It was 0.004 behind the old filter, whose gain at 15 to 20 /min was 0.68. 0.004 / 0.68 = 0.006 asks for
     the SAME chest motion at those rates, so the verdict moves only where the old filter was wrong. */
  var EFFORT_FLOOR_G = 0.006;
  /* Centred moving average whose window shortens at both ends. `movavg` copies its input over the last half
     window, so the band read 0 there and the low-pass rang through it: three extra breaths per recording. */
  function centredMean(arr, w) {
    var n = arr.length,
      half = w >> 1,
      sum = new Float64Array(n + 1),
      out = new Float64Array(n);
    for (var i = 0; i < n; i++) sum[i + 1] = sum[i] + arr[i];
    for (i = 0; i < n; i++) {
      var a = Math.max(0, i - half),
        b = Math.min(n, i + half + 1);
      out[i] = (sum[b] - sum[a]) / (b - a);
    }
    return out;
  }
  /* The chest-effort BAND MEASURE, shared by the summary and the ridge tracker. It was inline in
     `respiratoryEffort`; both layers now read ONE copy, so the absence criterion cannot differ
     between the summary a consumer sees and the estimator an analysis tool calls directly. */
  function chestEffortMeasure(chestRows, t0Ms, durSec, unit) {
    var baseMs = streamBaseMs(chestRows); // §7.2 anchor — chest may start after t0Ms
    // DEEP-AUDIT-II §7.3 — the passed `durSec` is the MAX over all streams (compute():501). Using it to
    // divide a CHEST-only quantity (breaths, sample rate) HALVES the value whenever a wrist file runs
    // longer than the chest strap. Both the respiratory rate and the hz fallback must divide by the
    // chest stream's OWN span — durationOf against the chest's own base cancels the (base − t0Ms) offset,
    // leaving the chest recording's true duration independent of the wrist.
    var chestDurSec = durationOf(chestRows, baseMs);
    // A caller with no multi-stream span (respiratoryRate) measures over the chest's own.
    if (!(durSec > 0)) durSec = chestDurSec;
    var hz = sampleHz(chestRows, t0Ms);
    if (!isFinite(hz) || hz <= 0) hz = chestRows.length / Math.max(1, chestDurSec);
    // use the axis with the largest respiratory-band variance (AP motion dominates effort)
    var axes = ['x', 'y', 'z'];
    var effortLp = butterSOS(4, Math.min(EFFORT_LP_HZ, 0.45 * hz), hz, 'low');
    var best = null;
    for (var a = 0; a < 3; a++) {
      var raw = new Float32Array(chestRows.length);
      for (var i = 0; i < chestRows.length; i++) raw[i] = toG(chestRows[i][axes[a]], unit);
      var wLo = Math.max(3, Math.round(hz * EFFORT_DRIFT_SEC));
      var lo = centredMean(centredMean(raw, wLo), wLo); // drift/gravity
      var band = new Float64Array(raw.length);
      for (i = 0; i < raw.length; i++) band[i] = raw[i] - lo[i];
      var sm = sosfiltfilt(band, effortLp); // cardiac
      var v = 0,
        mu = mean(sm);
      for (i = 0; i < sm.length; i++) v += (sm[i] - mu) * (sm[i] - mu);
      if (!best || v > best.var) best = { var: v, sig: sm };
    }
    // count zero-up-crossings → breaths
    var sig = best.sig,
      breaths = 0,
      lastUp = -1e9,
      minSepSec = 1.2; // <50 brpm ceiling
    for (i = 1; i < sig.length; i++) {
      if (sig[i - 1] <= 0 && sig[i] > 0) {
        var s2 = i / hz;
        if (s2 - lastUp >= minSepSec) {
          breaths++;
          lastUp = s2;
        }
      }
    }
    var minutes = chestDurSec / 60; // §7.3 — chest's own span, not the longest stream's
    var rate = minutes > 0 ? breaths / minutes : NaN;
    // amplitude proxy: RMS of the effort signal
    var rms = Math.sqrt(best.var / Math.max(1, sig.length));

    // ── effort SERIES — a per-epoch presence track. Standalone: MotionDex's own effort-trend read.
    //    PREDESIGNED for the Integrator apnea-typing fusion (§1.1): the cadence resolves a single
    //    ~10–30 s desat window, so a consumer can ask "effort present in [desat−15 s, end]?".
    //    `present:null` where the epoch has no chest samples — coverage-honest (absent ≠ not-recorded).
    // DEEP-AUDIT-II §7.1 — window each epoch by WALL-CLOCK TIME, not sample index. `sig` is 1:1 with
    // chestRows, so slicing it by `e·CAD·hz` assumes a gapless, exactly-uniform rate; on any gap or
    // off-nominal rate the sample-index window drifts away from the epoch's own `tEp` stamp, so the
    // effort-present flag the Integrator reads for apnea typing lands on the WRONG samples (typing comes
    // out INVERTED). Bucket each sample by its t0Ms-relative time instead — identical to the index window
    // on clean uniform data, correct across gaps. A moving pointer keeps it O(n) (tSec is non-decreasing).
    // §∅ — an UNSTAMPED sample (no device counter, no parsable host stamp) has no instant. The old
    // `i / hz` fallback placed it at its INDEX time, which nobody measured, so it could fill an epoch
    // the chest never covered and flip that epoch's `present` from null to a value — the same
    // fabricated-coverage defect §7.1 removed, back for the rows that carry no time. Such a sample
    // is NaN here, skipped by both pointers, and counted in `unstampedSamples`.
    var tSec = new Float64Array(sig.length);
    var nUnstamped = 0;
    for (i = 0; i < chestRows.length; i++) {
      var ts0 = relSecOf(chestRows[i], t0Ms, baseMs);
      if (ts0 == null) {
        tSec[i] = NaN;
        nUnstamped++;
      } else tSec[i] = ts0;
    }
    var series = [];
    var nE = Math.max(1, Math.ceil(durSec / EFFORT_CAD_SEC));
    var kp = 0;
    for (var e = 0; e < nE; e++) {
      var w0 = e * EFFORT_CAD_SEC,
        w1 = (e + 1) * EFFORT_CAD_SEC;
      var tEp = t0Ms != null ? t0Ms + Math.round(e * EFFORT_CAD_SEC * 1000) : null;
      while (kp < sig.length && !(tSec[kp] >= w0)) kp++; // a NaN (unstamped) sample never stops the pointer
      var ss = 0,
        cnt = 0;
      for (var k = kp; k < sig.length; k++) {
        var tk = tSec[k];
        if (Number.isNaN(tk)) continue; // unstamped — no instant, so no epoch
        if (tk >= w1) break;
        ss += sig[k] * sig[k];
        cnt++;
      }
      if (cnt < 3) {
        series.push({ tMs: tEp, amp: null, present: null });
        continue;
      }
      var eamp = Math.sqrt(ss / cnt);
      series.push({ tMs: tEp, amp: Math.round(eamp * 1e4) / 1e4, present: eamp >= EFFORT_FLOOR_G });
    }
    var presentEpochs = 0;
    for (var pz = 0; pz < series.length; pz++) if (series[pz].present === true) presentEpochs++;
    return { hz: hz, breaths: breaths, rate: rate, rms: rms, series: series, presentEpochs: presentEpochs, chestDurSec: chestDurSec, unstampedSamples: nUnstamped };
  }

  /* The §∅ absence criterion, stated ONCE. It is a CONJUNCTION on purpose: no zero crossing, no
     band RMS above the floor, and no epoch marked present. Any one term alone would null a weak
     but real night — a low-amplitude chest placement clears no floor, and a smooth waveform
     crosses zero rarely. All three together describe a flat signal. */
  function chestEffortAbsent(m) {
    return !!m && m.breaths === 0 && m.presentEpochs === 0 && !(m.rms >= EFFORT_FLOOR_G);
  }

  function respiratoryEffort(chestRows, t0Ms, durSec, unit) {
    if (!chestRows || chestRows.length < 30) return { hasData: false };
    if (!unit) return { hasData: false, reason: 'unit-unknown' };
    if (_counterLost(chestRows)) return { hasData: false, reason: 'counter-lost-time' };
    var m = chestEffortMeasure(chestRows, t0Ms, durSec, unit);
    /* ∅ THE CHEST'S OWN SPAN IS THE FRAME — for the breath count, the rate and the epoch series alike.
       `durSec` is 0 when no stream could be timed and the chest's own span is the documented fallback,
       so when THAT is unmeasured there is no frame at all. Two numbers rode it: `Math.max(1, …)`
       published a one-epoch effort series (with an amplitude), and `chestEffortMeasure`'s `hz`
       fallback divided the row count by `Math.max(1, null)` = 1 — the row count AS a sample rate.
       Measured on a 400-row untimed chest: `hz` 400, `rateBrpm` null, `hasData: false` and NO reason,
       so the refusal was real but the fabrication unnamed. A chest that WAS timed beside an untimed
       wrist keeps every number it had (§7.3). */
    if (m.chestDurSec == null) return { hasData: false, reason: 'duration-unknown' };
    var hz = m.hz,
      breaths = m.breaths,
      rate = m.rate,
      rms = m.rms,
      series = m.series;

    // ── RATE now comes from the spectral ridge tracker, not from zero crossings.
    // Same field, better number: on 26 corpus nights the zero-crossing rate scored
    // MAE 3.59 brpm against CPAP-flow truth (worse than a constant 1.50); the
    // spectral estimate scores 1.01. The zero-crossing count is RETAINED as
    // `nBreaths` beside a tracked rate, as the effort-waveform sanity check, and
    // `rateBrpmLegacy` holds its rate as a diagnostic. It is never the reported rate:
    // noise crosses zero too, so 20 s to 59 s of noise gave 20 to 30 /min (board #20271).
    var spec = respiratoryRate(chestRows, t0Ms, unit, { effortMeasure: m });
    var legacyRate = null;
    if (isFinite(rate)) legacyRate = Math.round(rate * 10) / 10;
    var outRate = null;
    var method = null;

    /* ── §∅ — A RATE OVER A SIGNAL WITH NO RESPIRATORY EFFORT IS THE TRACKER'S PRIOR ──────────────
       `respiratoryRate` feeds a FLAT likelihood for an UNCOVERED window, so the Viterbi transition
       prior carries the state across the hole. That is right for a sensor that was off. The coverage
       mask marks a CONSTANT signal as recorded, so it never takes that path: `respWindowSpectrum`
       returns a degenerate spectrum, and the prior then supplies a self-consistent ridge at high
       confidence. Row `2026-11-08-motiondex-respiratory-rate-reports-19-on-a-constant-signal`
       measured 19 br/min at 1 h and at 30 min, beside THIS SAME summary reporting `nBreaths` 0 and
       `amplitudeG` 0. The summary contradicted itself, and every surface carried the 19.

       THE CRITERION IS A CONJUNCTION, and that is deliberate. Any one term alone would null a weak
       but real night: a low-amplitude chest placement clears no floor, and a smooth waveform crosses
       zero rarely. All three together describe a flat signal. So the rate abstains only where the
       zero-crossing count, the band RMS and the per-epoch presence flags ALL say nothing happened.

       The reason is NAMED, never borrowed. `no-respiratory-effort` is not `no chest ACC`: the stream
       is present and recorded, and it carries no respiration. */
    var noEffort = chestEffortAbsent(m);
    var rateReason = null;

    if (spec.hasData && spec.medianBrpm != null && !noEffort) {
      outRate = spec.medianBrpm;
      method = spec.method;
    }
    if (noEffort) {
      /* NOT 0, and NOT the prior. A zero rate is a legal measurement elsewhere, so absence travels
         as null plus the reason, and the per-epoch track goes with it — every one of its epochs is
         the prior, not an observation. */
      outRate = null;
      method = null;
      rateReason = 'no-respiratory-effort';
    }
    /* The tracker gave no rate, so there is no rate. The reason is the tracker's own: it could not run
       (too few rows, no usable stamps, a span under one window), it recorded no window, or it refused each. */
    var refused = !noEffort && outRate == null;
    if (refused) {
      outRate = null;
      method = null;
      rateReason = spec.reason;
    }

    /* §∅ THE RATE'S COVERAGE IS ABSENT WHEN THERE IS NO RATE TO COVER. This published 0 both when the
       estimator never ran and when its series was discarded as the tracker's prior — beside a
       `rateBrpm` the legacy zero-crossing path still reported. Measured on the gapped chest stream
       above: `rateBrpm: 0.3`, `rateCoverage: 0`, `respRateReason: null`. Null travels with the
       node's own token, so the pair cannot separate again.
       A 0 IS CORRECT IN ONE CASE, `no-periodicity`: the windows were recorded and judged, and not one gave a
       rate. That is a measured 0 of N, so it stays beside the null rate. */
    var rateCov = null,
      rateCovReason = null;
    if ((spec.hasData || (refused && spec.series)) && !noEffort) {
      if (spec.coverage != null) rateCov = Math.round(spec.coverage * 1e3) / 1e3;
      else rateCovReason = spec.coverageReason || 'no-recorded-window';
    } else rateCovReason = noEffort ? 'no-respiratory-effort' : (refused && spec.reason) || 'no-rate-series'; // the cause that `respRateReason` names
    return {
      hasData: (spec.hasData && outRate != null) || (breaths >= 3 && isFinite(rate)),
      hz: hz,
      rateBrpm: outRate,
      // A count of the crossings of noise is not a count of breaths. In a slower period it counts the harmonic.
      nBreaths: refused ? null : breaths,
      amplitudeG: Math.round(rms * 1e4) / 1e4,
      series: series,
      cadenceSec: EFFORT_CAD_SEC,
      floorG: EFFORT_FLOOR_G,
      // ── added 2026-07-21 (additive; every field above is unchanged) ──
      rateSeries: (spec.hasData || (refused && spec.series)) && !noEffort ? spec.series : [],
      rateEpochSec: RR_HOP_SEC,
      rateCoverage: rateCov,
      rateCoverageReason: rateCovReason,
      respRateMethod: method,
      respRateReason: rateReason,
      rateBrpmLegacy: legacyRate,
      // ── added 2026-11-16 (additive): chest samples with no instant, left out of every effort epoch ──
      unstampedSamples: m.unstampedSamples,
      /* ── added 2026-12-24 (additive): the windows that passed the floor and that the share rule
         withheld. Present only when the rule withheld one or more, as `sensorOffEpochs` is. ── */
      ...(!noEffort && spec.windowsWithheld > 0 ? { respRateWithheld: spec.windowsWithheld } : {})
    };
  }

  // ════════════════════════════════════════════════════════════════════════
  //  SQI — motion signal quality → Ganglior `conf`
  // ════════════════════════════════════════════════════════════════════════
  function motionSQI(accRows, unit) {
    /* ∅ A PLACEHOLDER CONF IS NOT A QUALITY OF ZERO, at this layer either. The computed path below
       BOTTOMS OUT at `clamp(…, 0, 1)` on a clipped or flatlined stream, so a 0 from this function is
       a MEASURED worst case — exactly the confusion `sqiExportPair` was written to stop one layer
       down. The two refusal arms answered that same 0, and the whole summary published it: the KPI
       card drew `Signal quality 0.00×` beside the word `no-data`, a quality nobody measured on the
       same scale as one that was. Measured on origin: `motionSQI([], 'mg')` →
       `{conf: 0, flags:['no-data']}` and `compute({acc: 5 rows}).sqi.conf` → 0. Both readers already take a null arm
       (`sqiExportPair` here, `motiondex-render.js` KPI and card), so the value and the reason travel
       together as they do everywhere else in this node. */
    if (!accRows || accRows.length < 10) return { conf: null, flags: ['no-data'] };
    // a quality score over magnitudes of unknown scale is not a quality score
    if (!unit) return { conf: null, flags: ['unit-unknown'] };
    /* MZ-1 — every term below reads the three-axis magnitude. With one axis stuck that magnitude was
       not measured, so the score is absent and the flag names why. */
    var stuckQ = axisStuckRefusal(accRows, unit);
    if (stuckQ) return { conf: null, flags: [stuckQ.reason], stuckAxes: stuckQ.stuckAxes, medianG: stuckQ.medianG };
    var flags = [],
      n = accRows.length,
      clip = 0,
      flat = 0,
      last = null,
      staticN = 0;
    for (var i = 0; i < n; i++) {
      var gx = toG(accRows[i].x, unit),
        gy = toG(accRows[i].y, unit),
        gz = toG(accRows[i].z, unit);
      var m = Math.sqrt(gx * gx + gy * gy + gz * gz);
      if (m > 7.5) clip++; // >7.5 g → clip / impact-range (ACC full-scale abuse)
      if (last != null && Math.abs(m - last) < 1e-4) flat++;
      if (m < SENSOR_OFF_G) staticN++; // near-zero → sensor off / detached
      last = m;
    }
    var clipFrac = clip / n,
      flatFrac = flat / n,
      offFrac = staticN / n;
    if (clipFrac > 0.02) flags.push('clip');
    if (flatFrac > 0.5) flags.push('flatline');
    if (offFrac > SENSOR_OFF_SHARE) flags.push('sensor-off');
    var conf = clamp(1 - clipFrac * 5 - flatFrac - offFrac * 2, 0, 1);
    return { conf: Math.round(conf * 100) / 100, flags: flags, clipFrac: clipFrac, flatFrac: flatFrac, offFrac: offFrac };
  }

  /* ── ∅ · A PLACEHOLDER SQI IS NOT A QUALITY OF ZERO ───────────────────────────────────────────
     `motionSQI` returns `{ conf: null, flags: ['no-data'] }` under ten rows, and
     `{ conf: null, flags: ['unit-unknown'] }` over magnitudes of unknown scale. The flags carry the
     reason, and since 2026-11-17 the VALUE is null too, so a consumer reading `.conf` alone cannot
     take a placeholder for a measured worst case. The export projected the
     BARE conf under the `sqi` key and the flags stopped at that boundary. (The old line is NOT quoted
     here: a suite leg asserts this file no longer contains it, and a comment holding it would pass
     that leg over the very projection it guards.) The computed path reaches a real 0 as well — `clamp(1 - clipFrac*5 - flatFrac -
     offFrac*2, 0, 1)` bottoms out on a clipped or flatlined stream — so a consumer could not tell
     ten absent rows from the worst quality this node can MEASURE. The 2026-08-31
     ungated-surface sweep recorded this projection as the live path and called its safety a
     property of the producer, which is what §∅ refuses.

     The value and the node's OWN reason token travel together. A measured conf keeps its number and
     reads `reason: null` — A MEASURED 0 IS A MEASUREMENT and stays published. */
  var MD_SQI_ABSENT_FLAGS = ['no-data', 'unit-unknown', 'axis-stuck'];
  function sqiExportPair(s) {
    if (!s || typeof s !== 'object') return { value: null, reason: 'no-sqi-block' };
    var flags = Array.isArray(s.flags) ? s.flags : [];
    for (var i = 0; i < MD_SQI_ABSENT_FLAGS.length; i++) {
      if (flags.indexOf(MD_SQI_ABSENT_FLAGS[i]) >= 0) return { value: null, reason: MD_SQI_ABSENT_FLAGS[i] };
    }
    // an sqi block that carries no finite conf states that, rather than publishing `null` unexplained
    return typeof s.conf === 'number' && isFinite(s.conf) ? { value: s.conf, reason: null } : { value: null, reason: 'no-conf' };
  }

  // ════════════════════════════════════════════════════════════════════════
  //  COMPUTE — orchestrate the single-signal motion metrics
  //  input: { acc, gyro, mag, chestAcc }  (each = raw file text OR pre-parsed rows)
  //  acc/gyro/mag = the wrist/arm Verity streams; chestAcc = the H10 effort channel.
  // ════════════════════════════════════════════════════════════════════════
  function asRows(v, runsText, seams) {
    if (!v) return null;
    // `runsText` is the matching `…_ACCRUNS.txt` when the drop carried one. LAST and optional: absent
    // it, this is the exact single-argument call as before and no stream's bytes move.
    // `seams` is the `…_ACCSEAMS.txt` clock-seam sidecar on the same footing — bytes on the text road,
    // an already-parsed sidecar on the frame road, and `attachAccSeams` reads both (§4).
    /* MX-3 (Tern batch 187 F1): a 0-byte sidecar is the EMPTY STRING, which `runsText ||` read as no
       sidecar, so `parseAccRuns`'s named refusal for it never ran. Test the type, not the truth. */
    if (typeof v === 'string') return typeof runsText === 'string' || seams ? parseSensorXYZ(v, { runsText: runsText, seamsText: seams }) : parseSensorXYZ(v);
    /* A PRE-PARSED stream arrives from the orchestrated road, where the adapter already ran the
       parser — so the sidecar attaches HERE for that road rather than being lost at the boundary. */
    if (Array.isArray(v)) return seams ? attachAccSeams(v, seams) : v;
    return null;
  }
  /* THE DURATION IS MEASURED OR IT IS UNKNOWN — it is never divided out of an assumed rate.
     This used to end `: rows.length / 26`, fabricating a duration from a nominal 26 Hz whenever the
     last row resolved no time. Measured over the whole real corpus (616 ACC files · 121,429,712 rows ·
     690 h, both trees, NODE-EXPORT-DURATION-SEMANTICS §8.2) that branch fires **0 times** — but the
     delivered ACC rate across those same files runs **20.9–202.7 Hz** (H10 median 50.7, Verity 51.7),
     so where it DID fire it would misstate the recording by **0.8×–7.8×**: 462 s published for a 60 s
     record, beside a `startEpochMs` of `null`. Every other field on that path honestly says "unknown"
     and this one alone invented a number — Clock Contract §2.6, one layer up.

     ⚠ DO NOT REPLACE 26 WITH A BETTER CONSTANT. A measured median of ~51 Hz would be just as wrong for
     the 202.7 Hz files and the 20.9 Hz ones; "any assumed rate is wrong for some file" is already this
     repo's recorded finding (MOTIONDEX-RESPIRATORY-RATE-FOLLOWUPS §2). The fix is to stop assuming.

     Two changes. (1) Scan BACKWARD for the last row that resolves a time, instead of reading only the
     final row — a single stampless trailing row no longer discards the whole stream's duration, which
     is the same "read the last row that parses" rule `parsePPG` uses for `endEpochMs`. (2) When NO row
     resolves, return `null` — the honest absence — rather than a number nobody measured. */
  function durationOf(rows, t0Ms) {
    if (!rows || rows.length < 2 || _counterLost(rows)) return null;
    var base = streamBaseMs(rows);
    for (var i = rows.length - 1; i >= 0; i--) {
      var t = relSecOf(rows[i], t0Ms, base);
      if (t != null && t > 0) return t;
    }
    return null;
  }
  /* Largest of the per-stream durations, or null when not one of them could be measured. `Math.max`
     cannot do this job: it coerces null to 0, so a single unmeasurable stream would read as a real
     zero-length one and win nothing while hiding the absence. */
  function maxDuration(list) {
    var best = null;
    for (var i = 0; i < list.length; i++) if (list[i] != null && (best == null || list[i] > best)) best = list[i];
    return best;
  }
  /* SO-1 (Tern batch 157 S2) — the start of the EARLIEST stream, never the first non-empty slot. A merged
     recording whose arm file starts after its chest file took the arm's clock, so every chest epoch
     before it fell off the axis and the export named no offset. Each stream contributes its own first
     stamp; an epoch-0 stamp is a stamp (`!= null`), and no stamp in any stream stays null. */
  function firstTMs(rowsList) {
    var best = null;
    for (var i = 0; i < rowsList.length; i++) {
      var r = rowsList[i];
      if (!(r && r.length)) continue;
      for (var j = 0; j < r.length; j++) {
        if (r[j].tMs != null) {
          if (best === null || r[j].tMs < best) best = r[j].tMs;
          break;
        }
      }
    }
    return best;
  }

  /* MX-3 (Tern batch 187 F1) — `blankedEpochs` read `: 0` for every stream with no counted blank, so a
     night that never met an ACCRUNS sidecar published "no epoch blanked" as a measurement. Three
     inputs, kept apart: no sidecar (`no-runs-sidecar`), an empty or rule-less one (`sidecar-empty`),
     and a sidecar that states its rule, where zero blanks IS a count. `usable` is true only for the
     last. A sidecar whose every row is bad (`sidecar-rows-unreadable`) recorded gaps that nobody can
     place, so its zero is not a count. */
  function _mdRunsSidecarState(rows) {
    var rs = rows && rows._runsSidecar;
    if (rs && rows._runsOutside) return { usable: false, reason: 'sidecar-outside-record' };
    if (rs && rs.malformedRows && !rs.spans.length) return { usable: false, reason: 'sidecar-rows-unreadable' };
    if (rs && rs.comparable) return { usable: true, reason: null };
    if (rs || (rows && rows._runsSidecarReason)) return { usable: false, reason: 'sidecar-empty' };
    return { usable: false, reason: 'no-runs-sidecar' };
  }

  function _mdIngestCounts(rows) {
    if (!rows || rows._implausibleDropped == null) return null;
    return {
      implausible: rows._implausibleDropped,
      unmapped: rows._unmappedDropped == null ? null : rows._unmappedDropped,
      unmappedReason: rows._unmappedReason || null,
      short: rows._shortDropped == null ? null : rows._shortDropped,
      blankX: rows._blankXDropped == null ? null : rows._blankXDropped
    };
  }

  // first and last stamp of a stream, or null when no row has one
  function _mdStampSpan(rows) {
    var lo = Infinity,
      hi = -Infinity;
    for (var i = 0; rows && i < rows.length; i++) {
      var t = rows[i] ? rows[i].tMs : null;
      if (t == null || !isFinite(t)) continue;
      if (t < lo) lo = t;
      if (t > hi) hi = t;
    }
    return hi >= lo ? { lo: lo, hi: hi } : null;
  }

  /* ONE SESSION PER CALL (Tern #25744, M2). Two files of different nights in one drop gave one session
     of 86 700 s, with the posture of one night and the breathing of the other. A stream that shares no
     time with the FIRST stream of the input gives no result, and `setAside` names it. The rule has no
     permitted gap, because no source gives one. The input keeps the order of the drop.
     A stream with no stamp cannot be compared: it stays, and `timeUnknown` names it. When the first
     stream has no stamp, the first stream that has one is the reference.
     A runs sidecar whose rows all lie outside its stream is set aside too. A sidecar with no row says
     nothing about its time, and it stays. */
  function _mdOneSession(input, rows) {
    var out = { rows: rows, setAside: /** @type {{slot:string, reason:string}[]} */ ([]), timeUnknown: /** @type {string[]} */ ([]) };
    var names = Object.keys(input).filter(function (k) {
      return rows[k] && rows[k].length;
    });
    var ref = null;
    names.forEach(function (k) {
      var sp = _mdStampSpan(rows[k]);
      if (!sp) {
        if (names.length > 1) out.timeUnknown.push(k);
        return;
      }
      if (!ref) ref = sp;
      if (sp.lo > ref.hi || sp.hi < ref.lo) {
        rows[k] = null;
        [k, k + 'Runs', k + 'Seams'].forEach(function (n) {
          if (input[n]) out.setAside.push({ slot: n, reason: 'no-shared-time' });
        });
        return;
      }
      if (_mdRunsOutside(rows[k], sp)) out.setAside.push({ slot: k + 'Runs', reason: 'sidecar-outside-record' });
    });
    return out;
  }

  /* A RUNS SIDECAR WITH NO ROW INSIDE THE RECORD says nothing about it (Tern #25744 and #25802). Its
     spans go, and the state is not usable. The name states the fact and not a cause. A SEAM sidecar is
     not judged so: it lists only discontinuities, and one early seam in a file of the same stream is an
     ordinary row. `_mdSeamState` counts such a row as unplaced. */
  function _mdRunsOutside(rows, sp) {
    var runs = rows._runsSidecar && rows._runsSidecar.spans;
    rows._runsOutside = !!(
      runs &&
      runs.length &&
      runs.every(function (r) {
        return r.t0Ms > sp.hi || r.t1Ms < sp.lo;
      })
    );
    if (rows._runsOutside) rows._blankSpans = null;
    return rows._runsOutside;
  }

  function compute(input) {
    input = input || {};
    var _one = _mdOneSession(input, {
      acc: asRows(input.acc, input.accRuns, input.accSeams),
      gyro: asRows(input.gyro),
      mag: asRows(input.mag),
      chestAcc: asRows(input.chestAcc, input.chestAccRuns, input.chestAccSeams)
    });
    var acc = _one.rows.acc,
      gyro = _one.rows.gyro,
      mag = _one.rows.mag,
      chest = _one.rows.chestAcc;
    /* ∅ AN UNDETERMINED UNIT IS NOT MILLI-G. The parse boundary above already refuses to guess —
       `inferAccUnit` ends `return null; // nothing gravity-like — do not guess`, and `_unit` is left
       null when neither the header nor the magnitude oracle could decide. Defaulting to 'mg' HERE
       re-introduced the guess a thousand lines later, and the scale error it hides is 1000× for a
       stream actually in g (or 9.81× for m/s²) — `toG`'s own header records that exact 1000×
       mis-scale happening once before. Every magnitude-derived output rides on this: body position,
       actigraphy, respiratory effort and both SQIs. So the unit stays NULL and those outputs refuse
       with a named reason; the time-only facts (t0, duration, sample rate) are unaffected. */
    var accUnit = acc && acc._unit ? acc._unit : null,
      chestUnit = chest && chest._unit ? chest._unit : null;
    var t0Ms = firstTMs([acc, chest, gyro, mag]);
    // POSITION prefers the chest sensor (torso frame), falling back to the wrist ACC; ACTIGRAPHY prefers
    // the WRIST ACC (de-gravitated activity is a wrist signal), falling back to the position source.
    var posSrc = chest && chest.length > 10 ? chest : acc;
    var posUnit = posSrc === chest ? chestUnit : accUnit;
    var actiSrc = acc && acc.length > 10 ? acc : posSrc;
    var actiUnit = actiSrc === acc ? accUnit : posUnit;
    /* `durMeasured` is null when no stream could be timed. The windowing below is still handed 0 in
       that case, and that 0 is now read as an ABSENCE by every consumer that builds an epoch grid:
       bodyPosition, actigraphy and respiratoryEffort refuse with `duration-unknown` instead of
       flooring 0 into ONE fabricated 30 s epoch (`Math.max(1, Math.ceil(0 / epoch))`). This used to
       record the opposite — that 0 was an established in-band value because every consumer floored
       it — and the floor was the defect: measured on a 400-row untimed stream, `supineFrac: 1`,
       `immobileFrac: 1` and `hz: 400` (the row count) were all published off that one epoch. What
       must NOT be 0 is the PUBLISHED duration: a zero-length recording is a claim, and
       `NODE-EXPORT-RECORDING-DURATION` shows a node declaring one collapses to a point in the fold.
       That is published as null below. */
    var durMeasured = maxDuration([durationOf(acc, t0Ms), durationOf(chest, t0Ms), durationOf(gyro, t0Ms)]);
    var durSec = durMeasured == null ? 0 : durMeasured;
    /** @type {{ stream: string, lostMs: number, boundMs: number }[]} */
    var _lost = [];
    [
      { name: 'acc', rows: acc },
      { name: 'chestAcc', rows: chest },
      { name: 'gyro', rows: gyro },
      { name: 'mag', rows: mag }
    ].forEach(function (s) {
      if (_counterLost(s.rows)) _lost.push({ stream: s.name, lostMs: s.rows._counterLoss.lostMs, boundMs: s.rows._counterLoss.boundMs });
    });

    // the chest slot takes a file of the H10 alone (`slotFor`, adapters/polar-acc.js), so the slot is the mount
    var position = bodyPosition(posSrc, t0Ms, durSec, posUnit, posSrc && posSrc === chest ? MOUNT_H10 : null);
    var activity = actigraphy(actiSrc, t0Ms, durSec, actiUnit);
    /* The rows of the gap file that name no span. Their gaps stay in the signal, so `blankedEpochs` is a
       minimum. Present only with a gap file, and 0 is then a measured 0. The parser counted these rows,
       so the count stays when the activity block refuses. */
    var _actiGaps = actiSrc && actiSrc._runsSidecar;
    if (_actiGaps && _actiGaps.malformedRows != null) activity.unreadableGapRows = _actiGaps.malformedRows;
    var effort = respiratoryEffort(chest, t0Ms, durSec, chestUnit);
    // DEEP-AUDIT-II §7.5 — PER-STREAM SQI. `sqi` qualifies the posture/chest source (and the posture_change
    // event conf). A single SQI on the chest would leave the WRIST-derived movement metrics (immobileFrac,
    // movementIndex, activitySeries) qualified by a DIFFERENT sensor: a flatlined wrist under a clean chest
    // would read high confidence while the actigraphy is garbage. So the actigraphy stream carries its OWN
    // SQI. Reuse `sqi` when actigraphy ran on the SAME source (single-stream night) — identical by
    // construction, not by luck.
    var sqi = motionSQI(posSrc, posUnit);
    var sqiActivity = actiSrc === posSrc ? sqi : motionSQI(actiSrc, actiUnit);

    /* THE SEAM CHANNEL'S STATE FOR THE STREAM THE REFUSAL RAN ON. `immobileFrac` is the metric a
       recorded seam refuses, and it is derived from `actiSrc`, so that is the stream this export
       describes — named in the state rather than left for a reader to infer. Computed whether or not
       a sidecar arrived: an export silent about the channel reads as a night with no seams, which is
       what the owner's 2026-11-05 ruling refuses. */
    var _actiName = actiSrc === acc ? 'acc' : actiSrc === chest ? 'chestAcc' : null;
    var _actiSeams = placeRecordedAccSeams(actiSrc && actiSrc._recordedSeams, actiSrc, t0Ms, streamBaseMs(actiSrc));
    var _seamAnn = _mdSeamState(actiSrc, _actiSeams.placed, _actiSeams.unplaced, _actiSeams.beforeStart, _actiName);

    var _mdDomAx = _mdDominantStream([
      { name: 'acc', rows: acc },
      { name: 'chestAcc', rows: chest },
      { name: 'gyro', rows: gyro },
      { name: 'mag', rows: mag }
    ]);
    var summary = {
      node: 'MotionDex',
      t0Ms: t0Ms,
      /* THE RESYNC COUNT, WHERE THE EXPORT CAN REACH IT (DEVICE-TIME-HANDLING-2026-10-29 U5).
         `parseSensorXYZ` hangs its seam list on the row array (`out._clockResyncs`, :347) and sets the
         key only when it found one, so the whole signal stopped at `actigraphy`'s local `_seam` flag
         (:585) and `buildNodeExport` could not say whether this night's axis is seamed. A consumer
         reading the shared timing block has to be told the difference between a node that found no
         step and a node that never looked, which is why this is `null` ONLY when no stream parsed. */
      clockResyncs: _mdResyncCount([acc, chest, gyro, mag]),
      /* THE ARRIVAL instrument beside the DATA one above — see `parseAccSeams` for why the two
         disagree by construction, and `_mdSeamState` for the states it publishes. */
      seams: _seamAnn,
      /* THE HOST-DISCIPLINED AXIS OF THE DOMINANT STREAM (U4 of the same brief). `hostAxis` is the
         raw `DexClock.hostAxis` return — `buildNodeExport` forwards it to `DexExport.timingBlock`,
         which owns the fifteen-key shape and the null discipline; `clockAxis` is the published remainder
         (see `_mdClockAxis`). The correction itself was already applied to `relNs` at parse time. */
      hostAxis: _mdDomAx ? _mdPubAxis(_mdDomAx.rows._hostAxis) : null,
      exportAxis: _mdExportAxis(_mdDomAx),
      durSec: durMeasured == null ? null : Math.round(durMeasured),
      // Present only when a counter lost time, so every other night keeps its bytes.
      ...(_lost.length ? { counterLoss: _lost } : {}),
      // Present only when a file of the drop was set aside, or has no stamp to compare (M2).
      ...(_one.setAside.length ? { setAside: _one.setAside } : {}),
      ...(_one.timeUnknown.length ? { timeUnknown: _one.timeUnknown } : {}),
      /* MX-3 (Tern batch 187 F1) — whether the activity stream arrived with a USABLE run sidecar. The
         export reads it to tell a counted zero from a count nobody could make. */
      runsSidecar: _mdRunsSidecarState(actiSrc),
      streams: {
        // ∅ a stream that did not arrive has no row count (Jay MOT-2); 0 is a file that held no row
        acc: acc ? acc.length : null,
        gyro: gyro ? gyro.length : null,
        mag: mag ? mag.length : null,
        chestAcc: chest ? chest.length : null
      },
      /* THE ROWS THE PARSER DROPPED, per stream, beside the rows it kept. A stream the parser never saw
         (an array built by a caller) carries no counters, and that is `null`, never a zero: a zero would
         claim "nothing was dropped" about rows nobody counted (Tern batch 51, C3). */
      ingest: {
        /* API sweep F183 — the counts ride on the PARSED rows. The raw input is text or an array
           that never carries `_implausibleDropped`, so every stream read null here. */
        acc: _mdIngestCounts(acc),
        gyro: _mdIngestCounts(gyro),
        mag: _mdIngestCounts(mag),
        chestAcc: _mdIngestCounts(chest)
      },
      position: position,
      activity: activity,
      effort: effort,
      sqi: sqi,
      sqiActivity: sqiActivity,
      positionStream: posSrc ? (posSrc === acc ? 'acc' : 'chestAcc') : null,
      // SIGNAL-QUALITY-TABLE-2026-11-14 §7 — read by `motionSignalQuality` alone, so no light export carries it.
      sqCensus: mdSqCensus(
        [
          { name: 'acc', rows: acc },
          { name: 'chestAcc', rows: chest },
          { name: 'gyro', rows: gyro },
          { name: 'mag', rows: mag }
        ],
        { activity: _actiName, position: posSrc ? (posSrc === acc ? 'acc' : 'chestAcc') : null },
        t0Ms
      )
    };
    return summary;
  }

  // ════════════════════════════════════════════════════════════════════════
  //  SYNTHETIC IMU — deterministic (seeded) generator for the committed fixture
  //  + the equiv gate. No Date.now / Math.random (reproducible bytes).
  // ════════════════════════════════════════════════════════════════════════
  /* Counts the device-clock resync steps across every parsed stream. `null` when NOTHING parsed —
     nobody looked, which §∅ forbids reporting as `0`. A stream that parsed and carries no
     `_clockResyncs` key looked and found none, and contributes 0. */
  /* ONE EXPORT CARRIES ONE TIMING BLOCK, so one stream's axis has to speak for the night: the stream
     with the MOST ROWS, which is the stream the headline metrics ride. A chest strap and a wrist
     sensor are two devices with two crystals, and one block cannot describe both — so the stream
     that spoke is NAMED (`motion.clockAxis.stream`) instead of being silently merged with the
     others, and every stream keeps its own axis on its own row array. `null` when nothing parsed:
     nobody looked (§∅). */
  function _mdDominantStream(streams) {
    var best = null;
    for (var i = 0; i < streams.length; i++) {
      var s = streams[i];
      if (!s.rows || !s.rows.length) continue;
      if (best === null || s.rows.length > best.rows.length) best = s;
    }
    return best;
  }
  /* THE HOST AXIS ON THE INTEGRATOR-FACING SURFACE, in the fleet's reference shape — the field set is
     `ecgdex-dsp.js`'s `out.recording.hostAxis`, and the suite's seam gate reads BOTH blocks and
     compares them, so a §7 discriminator dropped here is a red rather than a quiet gap. Three fields
     are MotionDex's own and have no counterpart there: `stream` (which of up to four streams spoke),
     `anchorsDroppedPreResync` (ECGDex's key name, carried here as a number rather than an omission)
     and the seam list with its `hostOffsetMs`. Attached whether the axis held or refused, because a
     consumer must separate "no second clock" from "nobody looked" (§∅). */
  function _mdExportAxis(dom) {
    if (!dom) return null;
    var ax = dom.rows._hostAxis || null;
    var seams = dom.rows._clockResyncs || null;
    if (!ax) return null;
    var rate = _mdPubRate(ax);
    return {
      ok: ax.ok === true,
      applied: ax.applied === true,
      stream: dom.name,
      anchors: ax.n != null ? ax.n : null,
      /* ONE DEVICE CLOCK PER AXIS: the anchors read off the pre-resync counter never reached the
         spine, so `anchors` above is a post-seam count and this says what it cost. */
      anchorsDroppedPreResync: ax.anchorsDroppedPreResync != null ? ax.anchorsDroppedPreResync : null,
      // HA-1: the anchor losses, each present only when non-zero.
      nAnchorsAbsent: ax.nAnchorsAbsent > 0 ? ax.nAnchorsAbsent : undefined,
      nDeviceRepeats: ax.nDeviceRepeats > 0 ? ax.nDeviceRepeats : undefined,
      nDeviceContradictions: ax.nDeviceContradictions > 0 ? ax.nDeviceContradictions : undefined,
      ppm: rate.ppm,
      spanPpm: rate.spanPpm,
      /* `undefined` wherever the rate above IS the measurement, so a measured axis moves no byte of
         JSON — the `anchorsDroppedPreResync` discipline one field up, and PpgDex's in #4306. */
      ppmReason: rate.ppmReason,
      spanPpmReason: rate.spanPpmReason,
      drawnColumn: rate.drawnColumn,
      spanMs: ax.spanMs != null ? ax.spanMs : null,
      maxStepMs: ax.maxStepMs != null ? ax.maxStepMs : null,
      /* Read THIS, never a ~0 ppm, to decide whether a second clock disciplined the axis (§7). */
      independent: ax.independent != null ? ax.independent : null,
      spreadMs: ax.spreadMs != null ? ax.spreadMs : null,
      deviceDrawn: ax.deviceDrawn === true,
      drawnShare: ax.drawnShare != null ? ax.drawnShare : null,
      timingSource: ax.timingSource || null,
      /* Null on a drawn axis by the spine's own rule: sigma_y(tau) over `index x rate` describes the
         writer's arithmetic rather than a clock. Forwarded, never recomputed. */
      stability: ax.deviceDrawn === true || _mdAxisStep(ax) !== null ? null : ax.stability || null,
      reason: ax.reason || null,
      resyncs: seams && seams.length ? seams : null
    };
  }
  /* PLACED BELOW `_mdExportAxis` DELIBERATELY. The suite's seam gate finds the FIRST literal
     `out.recording.hostAxis` in this source — which is a sentence in the comment above the exporter —
     and then brace-matches from the next `{`. A function declared between the two becomes the block it
     compares against ECGDex, and the §7 discriminators read as missing. Hoisting makes this position
     equivalent to the reader; the gate makes it the only safe one. */
  /* ── A RATE OVER A DRAWN COUNTER IS AN ABSENCE, NOT A NUMBER (§∅; PpgDex, #4306) ─────────────
     Row `2026-11-03-the-shared-timing-block-quotes-a-rate-over-a-drawn-axis`. This node is the
     measured population: `synthetic_motiondex_golden.node-export.json` published `ppm: -3.8597` and
     `spanPpm: -6.4388` in BOTH blocks, beside `deviceDrawn: true`, `drawnShare: 0.7097`,
     `independent: false`, `applied: false` and a `reason` that says in two clauses that neither
     column is a clock. The object stated the absence and quoted the rate anyway.
     THE CONTROL IS THE SIBLING FIELD. `stability` was ALREADY null here on a drawn axis, because
     `clock.js` refuses a σ_y(τ) curve over `index × an assumed rate`. A ppm is the same claim one
     derivative down: the divergence of a host clock from a counter with no oscillator behind it.
     WHAT THIS DOES NOT TOUCH. The `fs`-style correction is not published here and `applied` already
     says whether one rode (`false` whenever the host column is inert), so nulling the QUOTE removes
     no arithmetic — the figures travel under `drawnColumn` for anyone diagnosing the counter.
     WHY THE REMEDY IS NODE-LOCAL AND NOT A GUARD IN `timingBlock`. `clock.js:623-640` records the
     measurement: gating on `deviceDrawn` in the shared path "was tried and reverted", because a
     synthetic fixture legitimately uses a uniform device axis (`devMs = i × 1000`) and is by
     construction indistinguishable from a fabricated one — it red 11 assertions including ECGDex's
     planted-drift recovery, "a real feature, not a fixture nit". So each node adopts the discipline
     as it re-cuts its own fixtures, which is why PpgDex did it inside PpgDex and this does it here.
     The shared block needs no edit: it reads `ppm` off the object passed to it, so a disciplined
     view reaches `recording.timing` through the spine unchanged.
     A REFUSED AXIS PUBLISHES NO RATE (Tern #32588, 1). `clock.js` refuses a pair of columns over its
     bound and leaves the rejected figure in `ppm`, so the page and the export quoted a rate that the
     node had refused. Both figures are null here, and the `reason` of the axis states the cause. There
     is no `drawnColumn`: this column was not drawn, and an empty container would stand for an absence. */
  function _mdPubRate(ax) {
    var raw = { ppm: ax && ax.ppm != null ? ax.ppm : null, spanPpm: ax && ax.spanPpm != null ? ax.spanPpm : null };
    if (!(ax && ax.ok === true)) return { ppm: null, spanPpm: null };
    // TRI-STATE: an axis that published no verdict is UNMEASURED, and that cannot collapse into "it is a clock".
    var drawn = ax.deviceDrawn !== undefined ? ax.deviceDrawn : null;
    if (drawn === false) {
      var step = _mdAxisStep(ax);
      return step === null
        ? _mdEndStep(ax)
          ? {
              ppm: raw.ppm,
              spanPpm: null,
              spanPpmReason: 'clock-apart — the first or the last anchor stands more than ' + MOTION_AXIS_MAX_STEP_MS + ' ms away from the rate, so the rate between the two ends is not given'
            }
          : raw
        : {
            ppm: null,
            spanPpm: null,
            ppmReason:
              'clock-apart — the two clocks move apart by ' +
              Math.round(step) +
              ' ms between two neighbour anchors (limit ' +
              MOTION_AXIS_MAX_STEP_MS +
              ' ms). A step of a clock or a long pause does this, so there is no rate'
          };
    }
    return {
      ppm: null,
      spanPpm: null,
      ppmReason:
        drawn === true
          ? ax.drawnReason || 'drawn-column — the device column is host-synthesised, so a rate against it describes a counter with no oscillator'
          : 'whether the device column is a clock is UNMEASURED, so no rate is published against it',
      drawnColumn: raw
    };
  }
  /* The step that refuses the rate, or null. It reads the SMOOTHED step: one wild anchor moves the raw
     one and leaves the rate alone. A step within ten anchors of an end is hidden by the same median,
     and there the rate is right too. THE REASON NAMES WHAT WAS SEEN, NOT A STEP: a pause of 6 hours at
     50 ppm moves the clocks 1,080 ms apart with no step at all, and its right rate is withheld too. */
  function _mdAxisStep(ax) {
    return ax && ax.ok === true && isFinite(ax.maxStepMs) && ax.maxStepMs > MOTION_AXIS_MAX_STEP_MS ? ax.maxStepMs : null;
  }
  /* A STEP NEAR AN END. The median hides it from `ppm`, and `spanPpm` reads the raw first and last
     anchor, so it takes the whole step (Tern #33092). The two figures differ there by the step. */
  function _mdEndStep(ax) {
    return ax.ppm != null && ax.spanPpm != null && ax.spanMs != null && (Math.abs(ax.spanPpm - ax.ppm) * ax.spanMs) / 1e6 > MOTION_AXIS_MAX_STEP_MS;
  }
  // The publication view of the axis: every quoted field as published, the rest of the spine's object as it stands.
  function _mdPubAxis(ax) {
    if (!ax) return null;
    var out = {};
    for (var k in ax) if (Object.prototype.hasOwnProperty.call(ax, k)) out[k] = ax[k];
    var rate = _mdPubRate(ax);
    out.ppm = rate.ppm;
    out.spanPpm = rate.spanPpm;
    if (rate.ppmReason !== undefined) out.ppmReason = rate.ppmReason;
    if (rate.spanPpmReason !== undefined) out.spanPpmReason = rate.spanPpmReason;
    if (rate.drawnColumn !== undefined) out.drawnColumn = rate.drawnColumn;
    // The estimator and the noise curve qualify the rate, and the step is in both.
    if (_mdAxisStep(ax) !== null) out.ppmEstimator = out.stability = null;
    return out;
  }
  /* The shared block states why an axis refused, and a stepped axis holds. So its empty figure had
     no reason there. This node made it empty, and this node names the cause. */
  function _mdNameStep(block, ax) {
    var why = ax && ax.deviceDrawn === false ? ax.ppmReason || ax.spanPpmReason : null;
    if (why) block.reason = block.reason ? block.reason + '; ' + why : why;
    return block;
  }
  function _mdResyncCount(streams) {
    var looked = false,
      n = 0;
    for (var i = 0; i < streams.length; i++) {
      var s = streams[i];
      if (!s || !s.length) continue;
      looked = true;
      if (s._clockResyncs && s._clockResyncs.length) n += s._clockResyncs.length;
    }
    return looked ? n : null;
  }

  function mulberry32(seed) {
    var s = seed >>> 0;
    return function () {
      s |= 0;
      s = (s + 0x6d2b79f5) | 0;
      var t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  // Emit a Polar-Sensor-Logger-format ACC stream: supine, quiet breathing, seeded jitter.
  function genSyntheticACC(opts) {
    opts = opts || {};
    var hz = opts.hz || 26,
      sec = opts.sec || 120,
      brpm = opts.brpm || 15,
      seed = opts.seed || 1;
    var rnd = mulberry32(seed);
    var startMs = Date.UTC(2026, 5, 10, 22, 0, 0); // fixed civil anchor (Clock Contract floating tMs)
    var nsBase = 599628000000000000;
    var lines = ['Phone timestamp;sensor timestamp [ns];X [mg];Y [mg];Z [mg]'];
    var n = Math.round(hz * sec),
      dtMs = 1000 / hz,
      dtNs = Math.round(1e9 / hz);
    // supine torso: gravity mostly on +Z; small AP respiratory sway on Z.
    // +Z (not −Z): at rest an accelerometer reads +1 g on the UP axis, so a
    // chest sensor worn anterior-face-out reads +1 g on Z when supine. This twin
    // emitted −1 g under a "supine" comment until 2026-07-20, which is why it
    // agreed with the inverted classifier instead of catching it.
    /* ADVERSARIAL OPTIONS (default off — every existing caller is unaffected).
       `flipAtSec`  — posture change: supine (gravity on +Z, respiratory sway on Z) becomes
                      left-lateral (gravity on +Y, sway on Y). This is the case the REAL corpus
                      cannot exercise: its gravity-roll IQR is 13.1–17.9°, i.e. one posture, so
                      posture robustness is otherwise UNTESTABLE. A fixed-axis or whole-night
                      max-variance estimator loses the breath after the flip; summing the three
                      band-passed axes survives it. That difference is the point of the twin.
       `pauseAtSec` / `pauseDurSec` — breathing stops (an apnea). The rate estimate over that
                      stretch is meaningless by construction, so the estimator must LOSE
                      CONFIDENCE rather than emit a confident wrong number. */
    var flipAt = opts.flipAtSec == null ? null : opts.flipAtSec;
    var pauseAt = opts.pauseAtSec == null ? null : opts.pauseAtSec;
    var pauseDur = opts.pauseDurSec == null ? 30 : opts.pauseDurSec;
    for (var i = 0; i < n; i++) {
      var tSec = i / hz;
      var resp = Math.sin(2 * Math.PI * (brpm / 60) * tSec); // breathing
      if (pauseAt != null && tSec >= pauseAt && tSec < pauseAt + pauseDur) resp = 0; // apnea
      var gx = 30 + (rnd() - 0.5) * 12;
      var gy = 40 + (rnd() - 0.5) * 12;
      var gz = 1000 + (rnd() - 0.5) * 10;
      var lateral = flipAt != null && tSec >= flipAt;
      if (lateral) {
        // gravity has rotated onto +Y; the respiratory sway rotates with it
        gy = 1000 + resp * 22 + (rnd() - 0.5) * 10;
        gz = 40 + (rnd() - 0.5) * 12;
      } else {
        gz += resp * 22; // ~+1 g + effort on the supine AP axis
      }
      var ms = startMs + i * dtMs;
      lines.push(isoStamp(ms) + ';' + (nsBase + i * dtNs) + ';' + Math.round(gx) + ';' + Math.round(gy) + ';' + Math.round(gz));
    }
    return lines.join('\n') + '\n';
  }
  // ISO-8601 no-zone stamp with ms, read via getUTC* (Clock Contract §5)
  function isoStamp(ms) {
    var d = new Date(ms);
    return (
      d.getUTCFullYear() +
      '-' +
      p2(d.getUTCMonth() + 1) +
      '-' +
      p2(d.getUTCDate()) +
      'T' +
      p2(d.getUTCHours()) +
      ':' +
      p2(d.getUTCMinutes()) +
      ':' +
      p2(d.getUTCSeconds()) +
      '.' +
      p2(d.getUTCMilliseconds(), 3)
    );
  }

  // ═══ SIGNAL QUALITY — the shared table's fifth adopter (SIGNAL-QUALITY-TABLE-2026-11-14 §7) ══════
  /* THE SPINE, RESOLVED AT CALL TIME, as `ppgdex-dsp.js` does it: a module-scope alias would oblige
     every realm that merely LOADS this file to carry `sq-table.js`, and only a rich export and the
     page ask for the table. A realm without the file throws here, by name. */
  function _sqSpine() {
    var S = typeof SQTable !== 'undefined' ? SQTable : undefined;
    if (!S) throw new Error('sq-table.js is absent from this realm, so no signal-quality fact can be computed here (SIGNAL-QUALITY-TABLE-2026-11-14 §7.4)');
    return S;
  }
  function _sqCell(value, unit, reason, extra) {
    return _sqSpine().sqCell(value, unit, reason, extra);
  }

  /* ONE PASS OVER ONE STREAM. It counts and it changes nothing.

     · COVERAGE is stamps with a sample against the instants the envelope holds at the median step. A
       stamp counts once, so a repeated row adds no coverage. Three things break the envelope and each
       refuses the share (owner ruling 2026-09-17: a discontinuity refuses): a device counter that
       stepped, a clock jump the box recorded inside the stream, and stamps that run backwards.
     · FLATLINE is the rule `ecgdex-dsp.js` states for its motion companion: a run of IDENTICAL
       triples at least one second long at the rate of this file. One repeated triple is ordinary at
       rest, and a second of them is a frozen sensor or a repeated radio frame. */
  var MD_SQ_FLAT_SEC = 1;
  /* THE EXPECTED COUNT WHEN THE SAMPLE RATE CHANGES IN THE FILE. One median step for the whole file
     expects too few rows in a faster part, and the excess hid a hole: 25 Hz, a hole of 3 minutes and
     50 Hz gave 33000 rows of 30001 expected, shown as 100 %. So each block of 256 steps has its own step.
     · The step of a block starts at its 10th percentile. It then moves to the mean of the steps from half to
       1.5 times itself, until it stays. A block that lost most of its rows at random still holds single
       steps, so its loss does not read as a slower rate. Host stamps that are not even have short steps that
       are no rate, and the moves take the answer from there to the middle of the single steps. A mean also
       reads a stamp grid of whole ms, where a median jumps from 8 to 9.
     · Within 10 % over all blocks the rate is one rate: the answer is null and the caller keeps its median.
       The exception is a median of two steps or more, which a file has when it lost over half its rows.
     · Else a step that is one step of its own block or of a neighbour expects one row. A longer one is a gap,
       and it expects half its rows at the rate before it and half at the rate after it. A step under half a
       step expects none: the late stamp before it already expected two.
     · THE STEPS MUST BE EVEN (Tern #28001). A host stamp can arrive late and keep its order; the next ones
       then come close together, and the step of the block falls to almost zero. So each step is held against
       the nearest whole number of block steps, from 1 up. It is even within a fifth of a step and 1 ms. When
       under 90 % of any block is even, the answer is null and the caller keeps its one median. The block
       that holds a change of the rate is the exception: it mixes two steps, and the block on each side is even.
     · A STALL IS NO FASTER RATE. After a radio stall the late rows can arrive together, 1 ms apart. Blocks with
       a shorter step than the blocks beside them take the step of those blocks when their rows fill their own
       time at it, within 2 %. A stall can lose rows too (Petrel #28064), and its gap can lie in the block
       before. So a block takes that step also when its own step is under a tenth of it. A change from 25 to
       208 Hz is a ratio of 8.3, so it stays a change of the rate. A burst at the
       start has no block before it, so a hole beside it is held against the longer step (Petrel #28134).
     · UNEVEN BLOCKS BETWEEN TWO EVEN BLOCKS OF ONE STEP hold no change of the rate. They take that step.
     LIMITS: a change of the rate in a stream with uneven stamps reads with the one median, so it can hide a
     hole. A part that lost each second row, with no single step left, looks the same as a slower rate. A hole can
     fill the time that a faster part then misses at the slow rate. It reads as a stall, and the share keeps
     the one median: 25 Hz, a hole of 360 s, then 50 Hz for 360 s reads 50 % and not 71 %. */
  var MD_SQ_BLOCK = 256,
    MD_SQ_ONE_RATE = 1.1,
    MD_SQ_PASSES = 30,
    MD_SQ_EVEN_STEP = 0.2,
    MD_SQ_EVEN_SEC = 0.001,
    MD_SQ_EVEN_SHARE = 0.9,
    MD_SQ_STALL_FILL = 0.02,
    MD_SQ_STALL_STEP = 0.1;
  function _mdExpectedByBlock(steps, stepSec) {
    var nB = Math.floor(steps.length / MD_SQ_BLOCK);
    if (nB < 2) return null;
    var level = [],
      isEven = [],
      lo = Infinity,
      hi = 0,
      b;
    for (b = 0; b < nB; b++) {
      var part = steps.slice(b * MD_SQ_BLOCK, b === nB - 1 ? steps.length : (b + 1) * MD_SQ_BLOCK).sort();
      var step = part[Math.floor(part.length / 10)];
      for (var pass = 0; pass < MD_SQ_PASSES; pass++) {
        var sum = 0,
          k = 0;
        for (var j = 0; j < part.length; j++)
          if (part[j] >= 0.5 * step && part[j] <= 1.5 * step) {
            sum += part[j];
            k++;
          }
        if (sum / k === step) break;
        step = sum / k;
      }
      var even = 0,
        within = MD_SQ_EVEN_STEP * step + Math.min(MD_SQ_EVEN_SEC, MD_SQ_EVEN_STEP * step);
      for (j = 0; j < part.length; j++) if (Math.abs(part[j] - Math.max(1, Math.round(part[j] / step)) * step) <= within) even++;
      isEven.push(even >= MD_SQ_EVEN_SHARE * part.length);
      level.push(step);
    }
    for (b = 1; b < nB; b++) {
      if (level[b] * MD_SQ_ONE_RATE >= level[b - 1]) continue;
      var beside = level[b - 1],
        end = b;
      while (end < nB && level[end] * MD_SQ_ONE_RATE < beside) end++;
      var from = b * MD_SQ_BLOCK,
        to = end === nB ? steps.length : end * MD_SQ_BLOCK,
        time = 0;
      for (var m = from; m < to; m++) time += steps[m];
      var full = Math.abs(time / beside - (to - from)) <= MD_SQ_STALL_FILL * (to - from);
      for (var f = b; f < end; f++)
        if (full || level[f] < MD_SQ_STALL_STEP * beside) {
          level[f] = beside;
          isEven[f] = true;
        }
      b = end;
    }
    for (b = 1; b < nB; b++) {
      if (isEven[b] || !isEven[b - 1]) continue;
      var next = b;
      while (next < nB && !isEven[next]) next++;
      if (next < nB && Math.max(level[b - 1], level[next]) <= MD_SQ_ONE_RATE * Math.min(level[b - 1], level[next]))
        for (; b < next; b++) {
          level[b] = level[b - 1];
          isEven[b] = true;
        }
    }
    for (b = 0; b < nB; b++) {
      if (level[b] < lo) lo = level[b];
      if (level[b] > hi) hi = level[b];
    }
    if (hi <= MD_SQ_ONE_RATE * lo && stepSec < 1.5 * hi) return null;
    for (b = 0; b < nB; b++) {
      if (isEven[b]) continue;
      if (!(b > 0 && b < nB - 1 && isEven[b - 1] && isEven[b + 1])) return null;
    }
    var expected = 1;
    for (var i = 0; i < steps.length; i++) {
      b = Math.min(nB - 1, Math.floor(i / MD_SQ_BLOCK));
      var d = steps[i],
        before = level[Math.max(0, b - 1)],
        after = level[Math.min(nB - 1, b + 1)];
      if (before < MD_SQ_STALL_STEP * after) before = after;
      if (d >= 1.5 * Math.max(level[b], before, after)) expected += Math.round((d / before + d / after) / 2);
      else if (d >= 0.5 * Math.min(level[b], before, after)) expected++;
    }
    return { expected: Math.round(expected), stepLoSec: lo, stepHiSec: hi };
  }
  function mdSqStream(rows, t0Ms) {
    if (!rows || !rows.length) return null;
    var base = streamBaseMs(rows),
      n = rows.length,
      steps = new Float64Array(n),
      nSteps = 0,
      stamps = 0,
      first = null,
      prev = null,
      backwards = false,
      i;
    for (i = 0; i < n; i++) {
      var t = relSecOf(rows[i], t0Ms, base);
      if (t == null || !isFinite(t)) continue;
      if (prev === null) {
        first = t;
        stamps = 1;
      } else if (t > prev) {
        steps[nSteps++] = t - prev;
        stamps++;
      } else if (t < prev) backwards = true;
      prev = t;
    }
    var whole = !backwards && !_counterLost(rows);
    var sorted = steps.slice(0, nSteps).sort();
    var stepSec = nSteps ? sorted[nSteps >> 1] : null;
    var byBlock = whole && stepSec ? _mdExpectedByBlock(steps.subarray(0, nSteps), stepSec) : null;
    var flatMin = stepSec ? Math.max(2, Math.ceil(MD_SQ_FLAT_SEC / stepSec - 1e-6)) : null;
    var flatSamples = 0,
      flatRuns = 0,
      run = 1;
    if (flatMin != null)
      for (i = 1; i <= n; i++) {
        var a = rows[i - 1],
          b = i < n ? rows[i] : null;
        if (b && b.x === a.x && b.y === a.y && b.z === a.z) {
          run++;
          continue;
        }
        if (run >= flatMin) {
          flatRuns++;
          flatSamples += run;
        }
        run = 1;
      }
    var at = placeRecordedAccSeams(rows._recordedSeams, rows, t0Ms, base);
    var seam = _mdSeamState(rows, at.placed, at.unplaced, at.beforeStart, null);
    return {
      samples: n,
      stamps: stamps,
      stepSec: stepSec,
      spanSec: first != null && whole ? prev - first : null,
      expected: byBlock ? byBlock.expected : stepSec && whole ? Math.round((prev - first) / stepSec) + 1 : null,
      stepRangeSec: byBlock ? { lo: byBlock.stepLoSec, hi: byBlock.stepHiSec } : null,
      backwards: backwards,
      counterLost: _counterLost(rows),
      resyncs: rows._clockResyncs ? rows._clockResyncs.length : 0, // absence-ok: the parser hangs the list only when it found a step, so no list is a count of none
      recordedSeams: at.placed,
      flatSamples: flatSamples,
      flatRuns: flatRuns,
      flatMinSamples: flatMin,
      stuckAxes: stuckAxes(rows),
      axis: rows._hostAxis || null,
      runsReason: _mdRunsSidecarState(rows).reason,
      seamsReason: seam.reason
    };
  }
  /* `walks` names the stream each epoch walk ran over, because a wrist-and-chest drop runs the two
     walks over two sensors and a column must not borrow the count of the other one. */
  function mdSqCensus(streams, walks, t0Ms) {
    var out = { walks: walks, streams: {} };
    streams.forEach(function (s) {
      out.streams[s.name] = mdSqStream(s.rows, t0Ms);
    });
    return out;
  }

  /* THE TWO LANES THIS TABLE READS (§3b), each over the accelerometers that arrived. One read sidecar
     makes the row `read`, and the columns themselves say which stream it changed. */
  function _mdAccLane(field, file, tail, ok) {
    return function (s, h) {
      var q = s && s.sqCensus ? s.sqCensus.streams : {};
      var accs = [q.acc, q.chestAcc].filter(Boolean);
      if (!accs.length) return { state: 'not-applicable', reason: 'this recording holds no accelerometer stream, so no motion sidecar can apply to it' };
      var why = null;
      for (var i = 0; i < accs.length; i++) {
        var r = accs[i][field];
        if (r === null || ok[r]) return { state: 'read', reason: null };
        if (r !== 'no-runs-sidecar' && r !== 'no-seam-sidecar') why = r;
      }
      if (why) return { state: 'not-read', reason: why + ': the file arrived beside the stream, and the reader refused it' };
      if (h.vendor) return { state: 'not-applicable', reason: h.naWhy(file) };
      return { state: 'absent', reason: h.absentWhy(file, tail) };
    };
  }
  var _MOTION_LANES = {
    accRuns: _mdAccLane('runsReason', '_ACCRUNS.txt', 'the held-value runs of the motion stream are unknown', {}),
    accSeams: _mdAccLane('seamsReason', '_ACCSEAMS.txt', 'the clock jumps of the motion stream are unknown, and unknown is not none', { 'seams-unplaced-on-axis': 1 })
  };

  /* THE SIDECAR LEDGER'S ROWS. The names are a projection of the registry in
     `tools/sidecar-census.mjs`, and the `sidecar-census` gate reds when this list drops one. */
  var _MD_NO_OPTICAL = 'the box writes it beside an optical stream, which this node does not ingest';
  var _MD_NO_ECG = 'the box writes it beside an ECG stream, which this node does not ingest';
  var _MD_NO_RING = 'the box writes it for the ring, whose streams this node does not ingest';
  var _MD_NIGHT_LOG = 'which binds to no stream, and no reader stands here';
  var _MOTION_SIDECAR_LEDGER = [
    { key: 'PPGRUNS', file: '_PPGRUNS.txt', label: 'Signal gaps — optical', state: 'not-applicable', reason: _MD_NO_OPTICAL },
    { key: 'PPGSEAMS', file: '_PPGSEAMS.txt', label: 'Clock jumps — optical', state: 'not-applicable', reason: _MD_NO_OPTICAL },
    { key: 'ACCRUNS', file: '_ACCRUNS.txt', label: 'Signal gaps — motion', lane: 'accRuns' },
    { key: 'PPG2WRUNS', file: '_PPG2WRUNS.txt', label: 'Signal gaps — optical, 2nd stream', state: 'not-applicable', reason: _MD_NO_OPTICAL },
    { key: 'ACCRAWRUNS', file: '_ACCRAWRUNS.txt', label: 'Signal gaps — motion, raw stream', state: 'not-applicable', reason: _MD_NO_RING },
    { key: 'ACCSEAMS', file: '_ACCSEAMS.txt', label: 'Clock jumps — motion', lane: 'accSeams' },
    { key: 'ECGRUNS', file: '_ECGRUNS.txt', label: 'Signal gaps — ECG', state: 'not-applicable', reason: _MD_NO_ECG },
    { key: 'ECGSEAMS', file: '_ECGSEAMS.txt', label: 'Clock jumps — ECG', state: 'not-applicable', reason: _MD_NO_ECG },
    { key: 'HRSEAMS', file: '_HRSEAMS.txt', label: 'Clock jumps — heart rate', state: 'not-applicable', reason: 'it describes a heart-rate stream, which this node does not ingest' },
    { key: 'PPISEAMS', file: '_PPISEAMS.txt', label: 'Clock jumps — beat intervals', state: 'not-applicable', reason: 'it describes a beat-interval stream, which this node does not ingest' },
    { key: 'RADIOCLOCK', file: '_RADIOCLOCK.csv', label: 'Radio clock log', state: 'not-read', reason: 'a log of the radio clock, ' + _MD_NIGHT_LOG },
    { key: 'LINK', file: '_LINK.csv', label: 'Bluetooth link log', state: 'not-read', reason: 'one file per night, ' + _MD_NIGHT_LOG },
    { key: 'RTCLOG', file: '_RTCLOG.csv', label: 'Ring clock log', state: 'not-applicable', reason: _MD_NO_RING },
    { key: 'OXYFRAME', file: '_OXYFRAME.txt', label: 'Ring contact log', state: 'not-applicable', reason: _MD_NO_RING },
    { key: 'CLOCK', file: '_CLOCK.csv', label: 'Host clock log', state: 'not-read', reason: 'a journal of what disciplined the host clock, ' + _MD_NIGHT_LOG },
    { key: 'PMDARRIVAL', file: '_PMDARRIVAL.csv', label: 'Packet arrival log', state: 'not-read', reason: 'the box logs the arrival of each packet of these streams here, and no reader stands here' },
    { key: 'CLOCKSYNC', file: 'CLOCKSYNC.csv', label: 'Device clock sync log', state: 'not-read', reason: 'a log of each clock-sync event and its skew, and no reader stands here' },
    { key: 'PMDNEG', file: 'PMDNEG.csv', label: 'Stream rate agreement log', state: 'not-read', reason: 'the box logs the rate each stream agreed to here, and no reader stands here' },
    { key: 'STARTS', file: 'STARTS.csv', label: 'Daemon start log', state: 'not-read', reason: 'a journal of each daemon start, ' + _MD_NIGHT_LOG },
    { key: 'WORN', file: 'WORN.csv', label: 'Wear state log', state: 'not-read', reason: 'a journal of the wear state of each device, ' + _MD_NIGHT_LOG },
    { key: 'WEDGEFIRE', file: 'WEDGEFIRE.csv', label: 'Device wedge log', state: 'not-read', reason: 'a journal of each device the box found wedged, ' + _MD_NIGHT_LOG },
    { key: 'ADAPTERHCI', file: 'ADAPTERHCI.csv', label: 'Radio health log', state: 'not-read', reason: 'a health report for each radio, ' + _MD_NIGHT_LOG },
    { key: 'OXYLIFE', file: 'OXYLIFE.csv', label: 'Ring lifecycle log', state: 'not-applicable', reason: _MD_NO_RING },
    { key: 'SESSIONDETECT', file: 'SESSIONDETECT.csv', label: 'CPAP session detector log', state: 'not-applicable', reason: 'the CPAP shadow runner writes it, and this node ingests no CPAP stream' },
    { key: 'AS11CLOCK', file: 'AS11CLOCK.csv', label: 'CPAP device clock log', state: 'not-applicable', reason: 'the CPAP clock discipline writes it, and this node ingests no CPAP stream' }
  ];

  /* A SESSION THAT CAME BACK FROM AN EXPORT HOLDS NO SAMPLE, so no cell of the table exists for it.
     The caller gets `null` and prints this sentence, never a table of invented absences. */
  var MOTION_SQ_NO_CENSUS = 'no-census: this session carries no sample census, because it came from an export and not from a recording';

  /* ── THE TEN FACTS, PER STREAM (§3) ──────────────────────────────────────────────────────────────
     Four columns, one for each stream this node can ingest. Each cell that holds no number names its
     reason and its state (owner ruling 2026-11-27, board #9467): `failed` draws with the reason, and
     `not-applicable` is a fact that cannot exist here. */
  function motionSignalQuality(s) {
    var q = s && s.sqCensus;
    if (!q) return null;
    var NA = { state: 'not-applicable' };
    var FACTS = ['nodeSqi', 'coverage', 'epochs', 'timing', 'drift', 'reference', 'flatline', 'rail', 'snr', 'mains'];
    var U = {
      nodeSqi: 'quality score of the whole stream, 0 to 1',
      coverage: '% of the recorded envelope with a sample',
      epochs: 'windows',
      timing: 'ppm of the device rate against the host axis',
      drift: 'ppm of the night rate against a named reference',
      reference: 'difference against a second instrument',
      flatline: '% of samples',
      rail: 'samples at the rail',
      snr: 'ratio of in-band to out-of-band power',
      mains: 'ratio of mains-band to in-band power'
    };
    var NO_DRIFT = 'no-walk: this node builds no rate walk over the night — the axis rate beside it is the figure for the whole record';
    var NO_RAIL = 'no-range: a rail is the full-scale limit of the converter, and no declared range for this stream reaches this node';

    function sqiCell(name) {
      if (name === 'gyro' || name === 'mag') return _sqCell(NaN, U.nodeSqi, 'no-score: this node scores its accelerometer streams alone', NA);
      var mine = q.walks.activity === name ? s.sqiActivity : q.walks.position === name ? s.sqi : null;
      if (!mine) return _sqCell(NaN, U.nodeSqi, 'no-score: neither walk of this node ran over this stream, so no score describes it');
      var pair = sqiExportPair(mine);
      return _sqCell(pair.value == null ? NaN : pair.value, U.nodeSqi, pair.reason + ': the score of this node refused over this stream', { flags: mine.flags || [] });
    }
    function coverageCell(c) {
      var seam = c.resyncs > 0 || c.recordedSeams > 0 || c.backwards || c.counterLost;
      /* More rows than the envelope can hold is a fault of the count, and a limit of 100 hid it. A stamp
         grid of whole ms gives a small excess on a complete stream, so the limit stays up to 5 %. */
      var tooMany = !seam && c.expected != null && c.stamps > 1.05 * c.expected;
      var ok = !seam && !tooMany && c.expected != null && c.expected > 1;
      return _sqCell(
        ok ? Math.min(100, (100 * c.stamps) / c.expected) : NaN,
        U.coverage,
        seam
          ? 'clock-seam: ' +
              (c.resyncs > 0
                ? 'the device counter of this stream stepped ' + c.resyncs + ' time(s)'
                : c.recordedSeams > 0
                  ? 'the box recorded ' + c.recordedSeams + ' clock jump(s) inside this stream'
                  : c.backwards
                    ? 'the stamps of this stream run backwards'
                    : 'the device counter of this stream stood still or ran slow while rows arrived') +
              ', so its envelope is not one continuous stretch'
          : tooMany
            ? 'more-rows-than-expected: this stream holds ' + c.stamps + ' stamps and one step for the whole file expects ' + c.expected + ', so its rate changed and no share is known'
            : 'too-short: this stream holds fewer than two stamps, so it has no envelope',
        {
          samples: c.samples,
          stamps: c.stamps,
          expected: c.expected,
          stepSec: c.stepSec,
          ...(c.stepRangeSec ? { stepRangeSec: c.stepRangeSec } : {}), // only where the expected count is not the span over `stepSec`
          spanSec: c.spanSec,
          resyncs: c.resyncs,
          recordedSeams: c.recordedSeams
        }
      );
    }
    function epochCell(name) {
      if (name === 'gyro' || name === 'mag') return _sqCell(NaN, U.epochs, 'no-walk: the epoch walks of this node read the accelerometer streams alone', NA);
      var act = q.walks.activity === name ? s.activity : null,
        pos = !act && q.walks.position === name ? s.position : null,
        w = act || pos;
      if (!w) return _sqCell(NaN, U.epochs, 'no-walk: neither walk of this node ran over this stream');
      return _sqCell(w.hasData ? w.coveredEpochs : NaN, U.epochs, (w.reason || 'no-epoch') + ': the epoch walk refused this stream', {
        walk: act ? 'movement' : 'posture',
        of: !w.hasData ? null : act ? act.epochs.length : pos.epochs,
        windowSec: w.hasData ? w.epochSec : null,
        lowCoverage: w.hasData ? w.lowCoverageEpochs : null,
        blanked: act && act.hasData && act.blankedEpochs != null ? act.blankedEpochs : null
      });
    }
    function timingCell(c) {
      var ax = c.axis,
        rate = _mdPubRate(ax),
        one = ax && ax.ok === true && ax.independent === false;
      var why = !ax
        ? 'no-axis: the rows of this stream reached this node with no host axis'
        : ax.ok !== true
          ? 'refused: ' + (ax.reason || 'the host axis named no reason')
          : rate.ppmReason
            ? rate.ppmReason
            : 'one-clock: the host column of this file was derived from the device counter, so the two columns are one clock and hold no rate';
      return _sqCell(one || rate.ppm == null ? NaN : rate.ppm, U.timing, why, {
        independent: ax && ax.independent != null ? ax.independent : null,
        deviceDrawn: ax && ax.deviceDrawn != null ? ax.deviceDrawn : null,
        timingSource: ax ? ax.timingSource || null : null,
        anchors: ax && ax.n != null ? ax.n : null,
        anchorsDroppedPreResync: ax && ax.anchorsDroppedPreResync != null ? ax.anchorsDroppedPreResync : null,
        spanMs: ax && ax.spanMs != null ? ax.spanMs : null,
        spreadMs: ax && ax.spreadMs != null ? ax.spreadMs : null,
        ppmEstimator: ax && _mdAxisStep(ax) === null ? ax.ppmEstimator || null : null,
        ppmUncertainty: ax && ax.deviceDrawn !== true && _mdAxisStep(ax) === null && ax.stability && ax.stability.ppmUncertainty != null ? ax.stability.ppmUncertainty : null,
        applied: ax ? ax.applied === true : null
      });
    }
    function flatCell(c) {
      var short = c.flatMinSamples == null || c.samples < MD_STUCK_MIN_SAMPLES;
      return _sqCell(
        short ? NaN : (100 * c.flatSamples) / c.samples,
        '% of samples in a run of one unchanged x, y and z',
        c.flatMinSamples == null
          ? 'no-rate: no two stamps of this stream differ, so a run has no length'
          : 'too-short: ' + c.samples + ' samples, and a constant run says nothing under ' + MD_STUCK_MIN_SAMPLES,
        { runs: c.flatRuns, samples: c.flatSamples, of: c.samples, runLimitSamples: c.flatMinSamples, runLimitSec: MD_SQ_FLAT_SEC, stuckAxes: c.stuckAxes }
      );
    }
    /* WHICH CELLS A SIDECAR MOVES, read off the code above: a clock jump the box recorded refuses the
       coverage share, and a blanking run refuses a movement epoch. The posture walk reads neither. */
    function effect(name) {
      var changed = name !== 'acc' && name !== 'chestAcc' ? [] : q.walks.activity === name ? ['coverage', 'epochs'] : ['coverage'];
      return {
        changed: changed,
        unchanged: FACTS.filter(function (k) {
          return changed.indexOf(k) < 0;
        }),
        how: changed.length
          ? 'a clock jump from the jump log refuses the coverage share' +
            (changed.length > 1 ? ', and a held-value run from the gap log refuses the movement window that holds it' : '') +
            '; no other cell reads a sidecar'
          : 'no cell of this column reads a sidecar, so its value before and after one is the same number',
        population: 'the call graph of this table, read cell by cell; the claim is structural and no run was diffed',
        measuredOn: null
      };
    }
    function column(name, stream, scope, absent) {
      var c = q.streams[name];
      var out = { stream: stream, scopeNote: c ? scope : null, inputNote: c ? null : absent };
      FACTS.forEach(function (k) {
        out[k] = _sqCell(NaN, U[k], absent, NA);
      });
      if (c) {
        var mag = name === 'mag',
          gyro = name === 'gyro';
        out.nodeSqi = sqiCell(name);
        out.coverage = coverageCell(c);
        out.epochs = epochCell(name);
        out.timing = timingCell(c);
        out.drift = _sqCell(NaN, U.drift, NO_DRIFT, NA);
        out.reference = _sqCell(
          NaN,
          U.reference,
          'no-reference: ' + (mag || gyro ? 'one sensor of this kind reaches this node' : 'the armband and the chest strap move apart, so neither holds the other to a number'),
          NA
        );
        out.flatline = flatCell(c);
        out.rail = _sqCell(NaN, U.rail, NO_RAIL, NA);
        out.snr = _sqCell(NaN, U.snr, 'not-measured: this node computes no in-band ratio for a motion stream', NA);
        out.mains = _sqCell(NaN, U.mains, 'not-measured: this node computes no mains ratio for a motion stream', NA);
      }
      out.sidecarEffect = effect(name);
      return out;
    }
    var out = { epochSec: 30, channels: {} };
    out.channels.acc = column(
      'acc',
      'motion:acc',
      'This column describes the armband accelerometer, over the whole recording.',
      'no-input: no armband accelerometer stream reached this node with this recording'
    );
    out.channels.chestAcc = column(
      'chestAcc',
      'motion:chest',
      'This column describes the chest-strap accelerometer, over the whole recording.',
      'no-input: no chest accelerometer stream reached this node with this recording'
    );
    out.channels.gyro = column(
      'gyro',
      'motion:gyro',
      'This column describes the gyroscope, over the whole recording. No metric of this node reads it.',
      'no-input: no gyroscope stream reached this node with this recording'
    );
    out.channels.mag = column(
      'mag',
      'motion:mag',
      'This column describes the magnetometer, over the whole recording. No metric of this node reads it.',
      'no-input: no magnetometer stream reached this node with this recording'
    );
    var row = Object.assign({}, s, { captureOrigin: _sqSpine().sqCaptureOrigin(s.fname || '') });
    out.sidecars = _MOTION_SIDECAR_LEDGER.map(function (r) {
      return _sqSpine().sqLedgerRow(r, row, _MOTION_LANES);
    });
    return out;
  }

  // ════════════════════════════════════════════════════════════════════════
  //  EXPORT — ganglior.node-export (node:"MotionDex")
  // ════════════════════════════════════════════════════════════════════════
  /* EXPORT-PATH-UNREACHABLE §2 — `opts` is additive and LAST (CLAUDE.md contract rule), so every
     existing 1-arg call still works. MotionDex's envelope was the only one in the fleet with NO
     `kernel` block at all, so the moment its export became reachable the Integrator greeted it with
     "Kernel drift: MotionDex (missing) — built against a different physiology rulebook". It was not
     built against a different rulebook; it just never said which one. Resolution order mirrors
     hrvdex-dsp.js: explicit opts.kernel → the realm's DexKernel → null (never fabricated). */
  function buildNodeExport(summary, opts) {
    summary = summary || {};
    opts = opts || {};
    var kfmt = opts.kernel ? { version: opts.kernel.VERSION, hash: opts.kernel.HASH } : typeof DexKernel !== 'undefined' && DexKernel ? { version: DexKernel.VERSION, hash: DexKernel.HASH } : null;
    var t0 = summary.t0Ms;
    // ONE evaluation per stream, read by the posture_change conf below and by the two export fields
    var sqiPos = sqiExportPair(summary.sqi),
      sqiAct = sqiExportPair(summary.sqiActivity);
    var events = [];
    // position-transition events (impulse per posture change) — the fusion currency
    var track = summary.position && summary.position.track;
    if (track && track.length) {
      var prev = null;
      for (var i = 0; i < track.length; i++) {
        var seg = track[i];
        /* A `mount-unknown` epoch goes out as an event of its own. A reader of the events that saw only
           the supine part of such a night would count each apnea as supine. */
        if (seg.pos === 'unknown' && seg.reason === 'mount-unknown') {
          if (prev !== 'mount-unknown') {
            events.push({
              t: seg.tStartMs != null ? fmtClock(seg.tStartMs) : null,
              tMs: seg.tStartMs,
              impulse: 'posture_change',
              node: 'MotionDex',
              conf: sqiPos.value,
              meta: { position: 'unknown', positionReason: 'mount-unknown' }
            });
            prev = 'mount-unknown';
          }
        } else if (seg.pos !== prev && seg.pos !== 'unknown') {
          events.push({
            t: seg.tStartMs != null ? fmtClock(seg.tStartMs) : null,
            tMs: seg.tStartMs,
            impulse: 'posture_change',
            node: 'MotionDex',
            /* the same pair: a posture_change under a placeholder SQI carries no confidence, and
               `crossnight-envelope.js:278` declares `conf` 0..1 OR null. Both placeholder states also
               refuse the position block, so no event reaches this line under either one today. */
            conf: sqiPos.value,
            meta: { position: seg.pos }
          });
          prev = seg.pos;
        }
      }
    }
    var out = {
      kernel: kfmt,
      /* schema v2.0, matching the rest of the fleet. This was `version: 1` — a NUMBER — and the label
         was the only thing about it that was v1: the payload already carries the v2 contract
         (`recording.startEpochMs` as the floating t0, and `ganglior_events[]` whose entries hold
         `impulse`/`node`/`conf`/`t` plus the absolute `tMs` CLAUDE.md §6 says new emitters SHOULD
         write). So this describes what the export already is; it does not relabel a v1 payload.

         The numeric form was not merely cosmetic. `validateNodeExport` warns "schema.version missing"
         (wrong — it was present, just not a string) and, worse, guards its unknown-MAJOR check with
         `typeof s.version !== 'string' || …`, so a numeric version short-circuits PAST the very
         warning that exists to catch an unrecognised major. `dex-contracts.js` also declares
         `version` a string. Measured over the 98 committed node-exports, this was one of only two
         warnings in the whole corpus. */
      schema: { name: 'ganglior.node-export', version: '2.0', node: 'MotionDex', nodeVersion: '1.0', bus: 'ganglior' },
      recording: {
        startEpochMs: t0,
        durSec: summary.durSec,
        ...(summary.counterLoss ? { counterLoss: summary.counterLoss, durSecReason: summary.durSec == null ? 'counter-lost-time' : null } : {}),
        /* ── THE SHARED TIMING BLOCK (DEVICE-TIME-HANDLING-2026-10-29-BRIEF U5) ────────────────────
           One shape on every node-export, built by one function (`dex-export.js timingBlock`, which
           carries the field list and the null discipline). Since U4 of the same brief MotionDex also
           DISCIPLINES its device counter against the host column (`_mdHostDiscipline`), so these
           numbers are measurements rather than nulls — and when the axis refused, the refusal's own
           reason travels with them instead of a borrowed one.
           Guarded like every other `DexExport` reach in this file; `dex-export.js` is inlined in all
           nine bundles and co-loaded by every realm that builds an export, so a `null` here is a
           load-order bug and the export-parity group reds on it rather than letting it pass. */
        /* `timingSource` is passed rather than inferred: the shared builder reads `deviceDrawn` and
           answers `host`, which on an UNAPPLIED axis would claim a host timeline nothing was placed
           on. The node owns the verdict (`_mdHostDiscipline`), so `recording.timing.timingSource` and
           `recording.hostAxis.timingSource` cannot disagree. */
        timing:
          typeof DexExport !== 'undefined' && DexExport && DexExport.timingBlock
            ? // TWO INSTRUMENTS, TWO COUNTS. `resyncs` is the counter-step scan of the parser. `seams` is
              // the count of the `…_ACCSEAMS.txt` sidecar, the one `recording.validity` publishes, so one
              // export never states two seam counts. With no sidecar the count is null and says why.
              _mdNameStep(
                DexExport.timingBlock({
                  hostAxis: summary.hostAxis,
                  timingSource: summary.hostAxis ? summary.hostAxis.timingSource : undefined,
                  resyncs: summary.clockResyncs,
                  seams: summary.seams ? summary.seams.seams : null,
                  seamsReason: summary.seams ? summary.seams.reason : null
                }),
                summary.hostAxis
              )
            : null
      },
      motion: {
        streams: summary.streams,
        ingest: summary.ingest,
        /* A BLOCK THAT REFUSED WHOLE holds a `reason` and none of the values below, and JSON drops an
           undefined key (Tern #32588, 6). `motionKeep` writes each one as null, and the reason of the
           block goes into the reason beside it. */
        supineFrac: summary.position ? motionKeep(summary.position.supineFrac) : null,
        // present only on a refused share, so a measured night keeps its bytes
        ...(summary.position && summary.position.supineFracReason ? { supineFracReason: summary.position.supineFracReason } : {}),
        dwellFrac: summary.position ? motionKeep(summary.position.dwellFrac) : null,
        /* MP-1 (Tern batch 117 M3) — the epochs that carry both shares above, and the epochs the
           coverage floor refused, so a reader sees the denominator beside the fraction. */
        dwellCoveredEpochs: summary.position ? motionKeep(summary.position.coveredEpochs) : null,
        /* INTEGRATOR-COMPARATORS A4 — THE POSTURE TRACK WITH ITS GAPS. The `posture_change` events drop an
           epoch that holds no posture, so a reader of the events cannot tell a held posture from a sensor
           that stopped. One run covers equal neighbours, and a run without a posture is null with a reason. */
        postureRuns: postureRuns(summary.position),
        postureStream: summary.positionStream || null,
        // Present only when the rule read an epoch.
        ...(summary.position && summary.position.postureRule != null ? { postureRule: summary.position.postureRule, postureMount: summary.position.mount || null } : {}),
        dwellLowCoverageEpochs: summary.position ? motionKeep(summary.position.lowCoverageEpochs) : null,
        /* MX-4 (Tern batch 196 M1) — the share of the posture grid the posture floor kept. The
           posture block can read the chest while the activity block reads the wrist, so
           `coveredFrac` below does not describe it. The cross-session fold weighs `supineFrac` by
           this share. Null when the posture block built no grid: an absent grid is not a covered 0. */
        dwellCoveredFrac: summary.position && summary.position.epochs > 0 && typeof summary.position.coveredEpochs === 'number' ? summary.position.coveredEpochs / summary.position.epochs : null,
        /* THE REASON THE DISTRIBUTION IS ABSENT, beside the absence itself (row
           `2026-11-15-motiondex-bodyposition-zero-distribution-over-no-epoch`). `bodyPosition` nulls
           every fraction when no epoch held a sample, and a null with no reason reads as "MotionDex
           had no wrist ACC". The stream arrived; no epoch of it carried a readable stamp. The
           `immobileFracReason` discipline five keys up: unconditional, and null on a measured night. */
        dwellFracReason: summary.position ? summary.position.dwellFracReason || summary.position.reason || null : null,
        /* MX-3 (Tern batch 175 F2) — the share of the night's 30 s epochs the actigraphy floor kept, so
           the cross-session fold can weight a night by what it measured. Null when no epoch grid
           exists (no activity block, or a refused duration): an absent grid is not a covered 0. */
        coveredFrac: summary.activity && summary.activity.epochs && summary.activity.epochs.length ? summary.activity.coveredEpochs / summary.activity.epochs.length : null,
        immobileFrac: summary.activity ? motionKeep(summary.activity.immobileFrac) : null,
        /* THE REASON BESIDE THE REFUSAL (row
           `2026-11-08-the-motiondex-clock-seam-reason-is-lost-in-the-export`). `:1089` nulls
           `immobileFrac` on a device-clock seam and writes `immobileFracReason: 'clock-seam'` beside
           it, because a fraction over a seam describes no continuous stretch of signal. The reason
           reached the live page (`_mxProvenanceNote`) and stopped there, so review mode and the
           Integrator read the null alone — and a null with no reason reads as a stream that never
           arrived.

           UNCONDITIONAL, and `null` on a measured night: that is the `sqiReason` discipline two keys
           down, and a consumer can then tell "no reason" from "key absent". ⚠️ A night with NO
           COVERED EPOCH also nulls the fraction and names no reason, so this field cannot yet
           separate those two absences. The render note above it tells the seam story in prose, so a
           second token needs its own sentence there. I state that in the PR body rather than borrow
           the seam's words for it. */
        immobileFracReason: summary.activity ? summary.activity.immobileFracReason || summary.activity.reason || null : null,
        movementIndex: summary.activity ? motionKeep(summary.activity.movementIndex) : null,
        /* The night total of the counts (Tern #32588, 4). It is null only when no epoch was covered, or
           when the block refused, and `accelStatsReason` below names the cause of both. */
        activityTotalCounts: summary.activity ? motionKeep(summary.activity.totalCounts) : null,
        /* MET-3 · ENMO, MAD and the mean vector magnitude, in g, over the covered epochs that
           `coveredFrac` counts. `accelStatsReason` is unconditional, and null on a measured night. */
        meanEnmoG: summary.activity && summary.activity.hasData ? summary.activity.meanEnmoG : null,
        madG: summary.activity && summary.activity.hasData ? summary.activity.madG : null,
        p95EnmoG: summary.activity && summary.activity.hasData ? summary.activity.p95EnmoG : null,
        meanAccG: summary.activity && summary.activity.hasData ? summary.activity.meanAccG : null,
        accelStatsReason: summary.activity ? (summary.activity.hasData ? summary.activity.accelStatsReason : summary.activity.reason || 'no-acc-rows') : 'no-acc-rows',
        /* MET-7a · the van Hees non-wear share over judged 30 min blocks, the population beside it,
           and `nonwearReason` unconditional, null on a judged night. */
        nonwearFrac: summary.activity && summary.activity.hasData ? summary.activity.nonwearFrac : null,
        nonwearBlocksJudged: summary.activity && summary.activity.hasData ? summary.activity.nonwearBlocksJudged : null,
        nonwearReason: summary.activity ? (summary.activity.hasData ? summary.activity.nonwearReason : summary.activity.reason || 'no-acc-rows') : 'no-acc-rows',
        /* MET-7b · the nonparametric rest-activity set. Each reason key is unconditional, and null on
           a record that measured its pair. */
        interdailyStability: summary.activity && summary.activity.hasData ? summary.activity.interdailyStability : null,
        intradailyVariability: summary.activity && summary.activity.hasData ? summary.activity.intradailyVariability : null,
        isIvReason: summary.activity ? (summary.activity.hasData ? summary.activity.isIvReason : summary.activity.reason || 'no-acc-rows') : 'no-acc-rows',
        l5EnmoG: summary.activity && summary.activity.hasData ? summary.activity.l5EnmoG : null,
        m10EnmoG: summary.activity && summary.activity.hasData ? summary.activity.m10EnmoG : null,
        relativeAmplitude: summary.activity && summary.activity.hasData ? summary.activity.relativeAmplitude : null,
        l5M10Reason: summary.activity ? (summary.activity.hasData ? summary.activity.l5M10Reason : summary.activity.reason || 'no-acc-rows') : 'no-acc-rows',
        /* MET-7c · the 24 h cosinor; `cosinorReason` is unconditional, and null on a fitted record. */
        cosinorMesorG: summary.activity && summary.activity.hasData ? summary.activity.cosinorMesorG : null,
        cosinorAmplitudeG: summary.activity && summary.activity.hasData ? summary.activity.cosinorAmplitudeG : null,
        cosinorAcrophaseMin: summary.activity && summary.activity.hasData ? summary.activity.cosinorAcrophaseMin : null,
        cosinorRhythmFrac: summary.activity && summary.activity.hasData ? summary.activity.cosinorRhythmFrac : null,
        cosinorReason: summary.activity ? (summary.activity.hasData ? summary.activity.cosinorReason : summary.activity.reason || 'no-acc-rows') : 'no-acc-rows',
        // per-epoch movement track — a MotionDex standalone read (movement timeline) AND the input the
        // Integrator gates HRV with (§2.4). `moving` is TRI-STATE: null = accelerometer not recording,
        // which must never be read as "still" (that is how a gap fabricates a quiet night).
        activitySeries:
          summary.activity && summary.activity.epochs
            ? summary.activity.epochs.map(function (e) {
                /* MX-2 (Tern batch 110 A3) — the epoch's refusal reason leaves the node with the epoch. The
                   engine writes `low-coverage` or `blanking-run` on a null epoch, and this reshape kept
                   only the count and the flag, so a null epoch read as an accelerometer that never
                   recorded. `null` on a measured epoch, so a reader tells "no reason" from "key absent". */
                return { tMs: e.tStartMs, count: e.count, moving: e.moving, reason: e.reason || null };
              })
            : null,
        activityCadenceSec: summary.activity && summary.activity.hasData ? summary.activity.epochSec : null,
        /* The two refusal counts beside the series. `lowCoverageEpochs` was built at the engine and no
           reader read it. The blanking count is a measured zero when activity ran and the sidecar
           blanked nothing, and `null` when no activity ran or the activity block refused: it examined no epoch. */
        lowCoverageEpochs: summary.activity && summary.activity.hasData ? summary.activity.lowCoverageEpochs : null,
        blankedEpochs:
          summary.activity && summary.activity.hasData
            ? summary.activity.blankedEpochs != null
              ? summary.activity.blankedEpochs
              : summary.runsSidecar && summary.runsSidecar.usable
                ? 0
                : null
            : null,
        /* MX-3 (Tern batch 187 F1) — why `blankedEpochs` is null: the activity block refused, and its
           reason comes first, or no usable sidecar arrived. Null on a night that has a count, and on a
           night with no activity block. */
        blankedEpochsReason: !summary.activity
          ? null
          : !summary.activity.hasData
            ? summary.activity.reason || 'no-acc-rows'
            : summary.activity.blankedEpochs == null && summary.runsSidecar && !summary.runsSidecar.usable
              ? summary.runsSidecar.reason
              : null,
        ...(summary.activity && summary.activity.unreadableGapRows != null ? { unreadableGapRows: summary.activity.unreadableGapRows } : {}),
        constantMagnitudeEpochs: summary.activity && summary.activity.hasData ? summary.activity.constantMagnitudeEpochs : null,
        ...(summary.activity && summary.activity.sensorOffEpochs ? { sensorOffEpochs: summary.activity.sensorOffEpochs } : {}),
        respRateBrpm: summary.effort ? motionKeep(summary.effort.rateBrpm) : null,
        /* The breath count and the effort RMS of the whole chest recording (Tern #32588, 5). The count is
           null with the rate, and `respRateReason` names the cause. */
        respBreathCount: summary.effort ? motionKeep(summary.effort.nBreaths) : null,
        effortAmplitudeG: summary.effort ? motionKeep(summary.effort.amplitudeG) : null,
        /* THE METHOD THAT PRODUCED THE RATE (residue `2026-09-02-motiondex-respratemethod-unexported`).
           The estimator has set `respRateMethod` since it shipped — and this reshape never named it, so
           it never left the node and the Integrator hardcoded a string over it. A rate whose estimator
           cannot be attributed is the thing §6A's box claimed to deliver. Emitted beside the value it
           describes so the two cannot separate again. */
        respRateMethod: summary.effort ? summary.effort.respRateMethod || null : null,
        /* THE REASON THE RATE IS ABSENT, beside the absence itself. Row
           `2026-09-02-motiondex-respratemethod-unexported` is the same defect one field over: a value
           whose attribution cannot leave the node gets one invented downstream. A null rate with no
           reason reads as "MotionDex had no chest ACC", which is wrong for a chest stream that
           recorded and carried no respiration. */
        /* A block that refused whole carries `reason` and no `respRateReason`, and the null left the node
           with no reason (Tern #26425 R4). */
        respRateReason: summary.effort ? summary.effort.respRateReason || summary.effort.reason || null : null,
        /* The share of the recorded windows that gave a rate, and why it is absent (Tern #26425 R1). A
           block that did not run has no share, and its reason is the one above. */
        respRateCoverage: summary.effort && summary.effort.rateCoverage != null ? summary.effort.rateCoverage : null,
        respRateCoverageReason: summary.effort ? summary.effort.rateCoverageReason || (summary.effort.rateCoverage == null ? summary.effort.reason || null : null) : null,
        // the windows that the share rule withheld, only when it withheld one or more (the rule names no token)
        ...(summary.effort && summary.effort.respRateWithheld > 0 ? { respRateWithheld: summary.effort.respRateWithheld } : {}),
        // effort-presence series — a MotionDex standalone read AND the Integrator apnea-typing input (§1.1).
        // Coverage-honest: an epoch's `present` is null where chest ACC was not recording, never a false absent.
        effortSeries: summary.effort && summary.effort.series ? summary.effort.series : null,
        effortCadenceSec: summary.effort ? motionKeep(summary.effort.cadenceSec) : null,
        effortFloorG: summary.effort ? motionKeep(summary.effort.floorG) : null,
        /* INTEGRATOR-COMPARATORS A1 — the chest rate over the night. `tMs` is the START of a window of
           `respRateWindowSec`, one window each `respRateEpochSec`. A null `brpm` beside a `conf` is a
           recorded window with no clear rate; a null `conf` is a window the sensor did not record. */
        respRateSeries: summary.effort
          ? (summary.effort.rateSeries || []).map(function (e) {
              return { tMs: e.tMs, brpm: e.brpm, conf: e.conf, ...(e.reason ? { reason: e.reason } : {}) };
            })
          : null,
        respRateEpochSec: summary.effort ? motionKeep(summary.effort.rateEpochSec) : null,
        respRateWindowSec: summary.effort ? RR_WIN_SEC : null,
        sqi: sqiPos.value,
        // the reason beside the value, UNCONDITIONALLY and `null` on a measured night (§∅, see sqiExportPair)
        sqiReason: sqiPos.reason,
        // DEEP-AUDIT-II §7.5 — per-stream SQI. `sqi` above qualifies the posture/chest source (and the
        // posture_change event conf); `sqiActivity` qualifies the WRIST stream the actigraphy metrics
        // (immobileFrac / movementIndex / activitySeries) are derived from. Equal to `sqi` on a
        // single-stream night; a consumer trusts the movement metrics against THIS, not the chest SQI.
        sqiActivity: sqiAct.value,
        sqiActivityReason: sqiAct.reason
      },
      ganglior_events: events
    };
    /* See `_mdExportAxis`. Assigned rather than inlined above because the suite's seam gate reads the
       literal `out.recording.hostAxis` out of this source and compares its fields against ECGDex's. */
    if (summary.exportAxis) out.recording.hostAxis = summary.exportAxis;
    /* A FILE THAT GAVE NO RESULT IS NAMED BY ITS SLOT (Tern #25802), and never by its file name. Without
       it a reader sees an absent stream and cannot know that a file was there. Each key is present only
       when its list holds something, so every other export keeps its bytes. */
    if (summary.setAside && summary.setAside.length) out.recording.setAside = summary.setAside;
    if (summary.timeUnknown && summary.timeUnknown.length) out.recording.timeUnknown = summary.timeUnknown;
    /* WHETHER A SEAM SIDECAR WAS READ AT ALL — UNCONDITIONALLY, the field set and the spelling
       ECGDex's `recording.validity` block established and PpgDex mirrors, so one reader folds three
       nodes. Owner ruling 2026-11-05: a night with no seam sidecar reads seams UNKNOWN, never as zero
       seams. This MOVES the committed bytes of every MotionDex export, the provenance fixture
       included, because an export silent about the channel is exactly what the ruling refuses. A
       measured zero carries NO reason; an absence carries `no-seam-sidecar`. */
    var seamAnn =
      summary && summary.seams && typeof summary.seams === 'object'
        ? summary.seams
        : { deviceAxis: null, seams: null, examined: null, placed: null, unplaced: null, boundMs: null, stream: null, reason: 'no-seam-sidecar' };
    out.recording.validity = Object.assign({}, out.recording.validity, {
      seams: seamAnn.seams,
      seamsExamined: seamAnn.examined,
      seamsPlaced: seamAnn.placed,
      seamsUnplaced: seamAnn.unplaced,
      seamsBoundMs: seamAnn.boundMs,
      seamsStream: seamAnn.stream,
      seamsDeviceAxis: seamAnn.deviceAxis,
      seamsReason: seamAnn.reason
    });
    /* …AND WHICH STREAM THE FILE ITSELF DECLARED, when that is not this one. Assigned
       CONDITIONALLY, like `coverage` and `clockResyncs` above, so a clean export's bytes do not
       move: the owner's ruling asks that the CHANNEL be stated unconditionally, which `seams` and
       `seamsReason` already do. This key is the diagnostic beside the reason — without it a reader
       of `seam-foreign-stream` cannot tell WHICH companion arrived, and the count it would have
       inferred belongs to another stream (∅). */
    if (seamAnn.sidecarStream != null) out.recording.validity.seamsSidecarStream = seamAnn.sidecarStream;
    // RICH ONLY: a caller that does not ask gets the same bytes as before the key existed.
    if (opts.rich) {
      out.signalQuality = motionSignalQuality(summary);
      if (!out.signalQuality) out.signalQualityReason = MOTION_SQ_NO_CENSUS;
    }
    return out;
  }

  /* ── THE MULTI-SESSION SERIES ENVELOPE (row `2026-11-24-four-nodes-summary-export-payload-has-no-known-answer`) ──
     `motiondex-app.js exportJSON` built this wrapper INLINE, and no committed fixture read it. Every
     MotionDex fixture drives `buildNodeExport(compute(...))`, which answers with ONE envelope, so a
     fabricated value in the wrapper reded nothing. The per-session items always came from
     `buildNodeExport`; the wrapper around them did not.

     ONE `generated` stamp. The app read `new Date().toISOString()` TWICE on this road, once inside
     `schema` and once at the top level, so a call that crossed a millisecond boundary wrote two
     different stamps into one file. One read cannot disagree with itself.

     `crossNight` arrives from the CALLER and this builder reaches for no global. The app owns the
     realm question — a page without `motiondex-cross.js` has no aggregate to publish — and §∅ says
     an absent block stays `null` rather than an empty object that reads as measured. */
  function motionBuildSeriesExport(list, opts) {
    opts = opts || {};
    var recs = Array.isArray(list) ? list : [];
    if (recs.length === 0) return null;
    var generated = opts.generated || new Date().toISOString();
    var k = opts.kernel;
    return {
      kernel: k ? { version: (k.version != null ? k.version : k.VERSION) || null, hash: (k.hash != null ? k.hash : k.HASH) || null } : null,
      schema: {
        name: 'ganglior.node-export',
        version: '2.0',
        node: 'MotionDex',
        nodeVersion: '1.0',
        multiRecording: true,
        generated: generated,
        provenance: opts.provenance !== undefined ? opts.provenance : null,
        doc: 'Array of per-session v2.0 envelopes (each element is Integrator-readable unchanged) + a ganglior.crossnight v1.0 aggregate header.'
      },
      generated: generated,
      recordingCount: recs.length,
      crossNight: opts.crossNight !== undefined ? opts.crossNight : null,
      recordings: recs
    };
  }

  /* ── SELF-INGEST — RE-LOAD THIS NODE'S OWN EXPORT AS A REVIEW ────────────────────────────────────
     Row `2026-12-05-two-nodes-promise-a-lossless-re-load-they-never-built`, MotionDex leg. The
     pattern is the CPAPDex pass of SELF-INGEST-FOLLOWUPS-2026-07-03 (`cpapdex-fusion.js
     cpapLoadOwnExport`), as `eegdex-dsp.js eegLoadOwnExport` copied it: detect the envelope, refuse
     a foreign node by name, hand the stored tree back, and never recompute, re-grade or re-stamp.
     A re-load is a VIEW of a past computation, so this path never calls `GangliorProvenance.stamp()`.

     PURE AND DOM-FREE. `motionReviewSummary` is the INVERSE of the field map in `buildNodeExport`
     above: it puts each stored value back under the key the renderer reads, and it computes
     nothing. A key the export does not carry stays `null` (§∅). The export carries no covered-epoch
     count for the activity grid and no SQI flag list, so the review names each as absent. The posture
     track comes back from `postureRuns`. An export from before those runs, the night total of the
     counts, the breath count or the effort RMS lacks the key, and the review keeps its dash.

     `hasData` states whether the export STORES an answer for the block. A block that the node refused
     has a reason and a null series, so the review keeps it without data and with that reason.

     THE STORED TREE IS NOT TOUCHED. The review flags sit on the view objects this function builds,
     and `raw` is the reader's own JSON as parsed. */
  function motionKeep(v) {
    return v == null ? null : v;
  }

  /* The epoch track that `postureRuns` folded. A run with no position gives epochs with no position,
     and each one keeps the reason of its run. Null when the export holds no run. */
  function motionTrackOf(list) {
    if (!Array.isArray(list) || !list.length) return null;
    var step = MD_POSTURE_EPOCH_SEC * 1000,
      out = [];
    list.forEach(function (r) {
      if (!r || typeof r.startMs !== 'number' || typeof r.endMs !== 'number' || !isFinite(r.startMs) || !isFinite(r.endMs)) return;
      var n = Math.round((r.endMs - r.startMs) / step);
      for (var i = 0; i < n; i++) out.push(r.pos == null ? { tStartMs: r.startMs + i * step, pos: 'unknown', reason: motionKeep(r.reason) } : { tStartMs: r.startMs + i * step, pos: r.pos });
    });
    return out.length ? out : null;
  }

  function motionReviewSummary(el) {
    var rec = (el && el.recording) || {},
      m = (el && el.motion) || {},
      val = rec.validity || null,
      tim = rec.timing || null;
    /* A reason alone proves a stored answer only in an export that lacks the key beside it. A key that is
       there and null, with a reason, is a block that the node refused whole. */
    var hasPos = m.dwellFrac != null || m.supineFrac != null || m.dwellCoveredEpochs != null || (m.dwellFracReason != null && m.dwellCoveredEpochs === undefined);
    var hasAct = Array.isArray(m.activitySeries) || m.immobileFrac != null || m.movementIndex != null || (m.immobileFracReason != null && m.activitySeries === undefined);
    var hasEff = Array.isArray(m.effortSeries) || m.respRateBrpm != null || (m.respRateReason != null && m.effortSeries === undefined);
    return {
      _reviewMode: true,
      _fromExport: true,
      t0Ms: motionKeep(rec.startEpochMs),
      durSec: motionKeep(rec.durSec),
      streams: motionKeep(m.streams),
      ingest: motionKeep(m.ingest),
      positionStream: motionKeep(m.postureStream),
      position: {
        hasData: hasPos,
        ...(!hasPos && m.dwellFracReason != null ? { reason: m.dwellFracReason } : {}),
        mount: motionKeep(m.postureMount),
        postureRule: motionKeep(m.postureRule), // null for an export of the first rule
        supineFrac: motionKeep(m.supineFrac),
        supineFracReason: motionKeep(m.supineFracReason),
        unknownFrac: m.dwellFrac ? motionKeep(m.dwellFrac.unknown) : null,
        dwellFrac: motionKeep(m.dwellFrac),
        dwellFracReason: motionKeep(m.dwellFracReason),
        coveredEpochs: motionKeep(m.dwellCoveredEpochs),
        lowCoverageEpochs: motionKeep(m.dwellLowCoverageEpochs),
        coveredFrac: motionKeep(m.dwellCoveredFrac),
        epochSec: hasPos ? MD_POSTURE_EPOCH_SEC : null,
        track: motionTrackOf(m.postureRuns)
      },
      activity: {
        hasData: hasAct,
        ...(!hasAct && m.immobileFracReason != null ? { reason: m.immobileFracReason } : {}),
        immobileFrac: motionKeep(m.immobileFrac),
        immobileFracReason: motionKeep(m.immobileFracReason),
        movementIndex: motionKeep(m.movementIndex),
        meanEnmoG: motionKeep(m.meanEnmoG),
        madG: motionKeep(m.madG),
        p95EnmoG: motionKeep(m.p95EnmoG),
        meanAccG: motionKeep(m.meanAccG),
        accelStatsReason: motionKeep(m.accelStatsReason),
        nonwearFrac: motionKeep(m.nonwearFrac),
        nonwearBlocksJudged: motionKeep(m.nonwearBlocksJudged),
        nonwearReason: motionKeep(m.nonwearReason),
        interdailyStability: motionKeep(m.interdailyStability),
        intradailyVariability: motionKeep(m.intradailyVariability),
        isIvReason: motionKeep(m.isIvReason),
        l5EnmoG: motionKeep(m.l5EnmoG),
        m10EnmoG: motionKeep(m.m10EnmoG),
        relativeAmplitude: motionKeep(m.relativeAmplitude),
        l5M10Reason: motionKeep(m.l5M10Reason),
        cosinorMesorG: motionKeep(m.cosinorMesorG),
        cosinorAmplitudeG: motionKeep(m.cosinorAmplitudeG),
        cosinorAcrophaseMin: motionKeep(m.cosinorAcrophaseMin),
        cosinorRhythmFrac: motionKeep(m.cosinorRhythmFrac),
        cosinorReason: motionKeep(m.cosinorReason),
        // the stored series under the key names the engine wrote, one entry per stored entry
        epochs: Array.isArray(m.activitySeries)
          ? m.activitySeries.map(function (e) {
              return { tStartMs: motionKeep(e && e.tMs), count: motionKeep(e && e.count), moving: motionKeep(e && e.moving), reason: motionKeep(e && e.reason) };
            })
          : null,
        epochSec: motionKeep(m.activityCadenceSec),
        coveredFrac: motionKeep(m.coveredFrac),
        coveredEpochs: null,
        totalCounts: motionKeep(m.activityTotalCounts),
        // a stored null has a cause, and an absent key has none
        totalCountsReason: m.activityTotalCounts === null ? motionKeep(m.accelStatsReason) : null,
        lowCoverageEpochs: motionKeep(m.lowCoverageEpochs),
        blankedEpochs: motionKeep(m.blankedEpochs),
        blankedEpochsReason: motionKeep(m.blankedEpochsReason),
        ...(m.unreadableGapRows != null ? { unreadableGapRows: motionKeep(m.unreadableGapRows) } : {}),
        constantMagnitudeEpochs: motionKeep(m.constantMagnitudeEpochs),
        ...(m.sensorOffEpochs != null ? { sensorOffEpochs: motionKeep(m.sensorOffEpochs) } : {})
      },
      effort: {
        hasData: hasEff,
        ...(!hasEff && m.respRateReason != null ? { reason: m.respRateReason } : {}),
        rateBrpm: motionKeep(m.respRateBrpm),
        respRateMethod: motionKeep(m.respRateMethod),
        respRateReason: motionKeep(m.respRateReason),
        rateCoverage: motionKeep(m.respRateCoverage),
        rateCoverageReason: motionKeep(m.respRateCoverageReason),
        ...(m.respRateWithheld != null ? { respRateWithheld: motionKeep(m.respRateWithheld) } : {}),
        series: Array.isArray(m.effortSeries) ? m.effortSeries : null,
        cadenceSec: motionKeep(m.effortCadenceSec),
        floorG: motionKeep(m.effortFloorG),
        rateSeries: Array.isArray(m.respRateSeries) ? m.respRateSeries : null,
        rateEpochSec: motionKeep(m.respRateEpochSec),
        nBreaths: motionKeep(m.respBreathCount),
        amplitudeG: motionKeep(m.effortAmplitudeG)
      },
      sqi: { conf: motionKeep(m.sqi), reason: motionKeep(m.sqiReason), flags: null },
      sqiActivity: { conf: motionKeep(m.sqiActivity), reason: motionKeep(m.sqiActivityReason), flags: null },
      // the seam channel, back under the names `summary.seams` carries. No validity block is no channel.
      seams: val
        ? {
            seams: motionKeep(val.seams),
            examined: motionKeep(val.seamsExamined),
            placed: motionKeep(val.seamsPlaced),
            unplaced: motionKeep(val.seamsUnplaced),
            boundMs: motionKeep(val.seamsBoundMs),
            stream: motionKeep(val.seamsStream),
            deviceAxis: motionKeep(val.seamsDeviceAxis),
            reason: motionKeep(val.seamsReason),
            sidecarStream: motionKeep(val.seamsSidecarStream)
          }
        : null,
      clockResyncs: tim ? motionKeep(tim.resyncs) : null,
      timing: tim,
      hostAxis: motionKeep(rec.hostAxis)
    };
  }

  function motionLoadOwnExport(json) {
    // 1 · detect — a ganglior.node-export at all?
    if (!(json && json.schema && json.schema.name === 'ganglior.node-export'))
      return { ok: false, reason: 'not-node-export', message: 'Not a node-export — drop Polar Sensor Logger IMU files, or MotionDex’s own .json export.' };
    // 2 · guard — a node only re-ingests its OWN kind. A foreign export is refused with a redirect.
    var node = ((json.schema.node || '') + '').trim();
    if (node !== 'MotionDex')
      return {
        ok: false,
        reason: 'foreign-node',
        node: node,
        message: 'This is a ' + (node || 'non-MotionDex') + ' export — open it in ' + (node || 'its own node') + ', or drop it into the Integrator to fuse.'
      };
    // 3 · unwrap. A multi-session file holds its envelopes in `recordings[]`; a single session IS
    //     the envelope. An element with neither block is no session, and a file with no session is
    //     a named refusal, never an empty view.
    var isSession = function (el) {
      return !!(el && el.recording && el.motion);
    };
    var multi = Array.isArray(json.recordings);
    var carrier = multi ? json.recordings.filter(isSession) : isSession(json) ? [json] : [];
    if (!carrier.length) return { ok: false, reason: 'no-session', node: node, message: 'This MotionDex export carries no recording block with a motion block, so there is no session to show.' };
    // the events of every element, chronological by tMs on a COPY. An event with no stamp sorts
    // LAST in arrival order, which states the absence instead of reading it as 1970.
    // `eventsAbsentIn` counts the sessions that hold no list, so a reader never prints 0 for them.
    var events = [],
      eventsAbsentIn = 0;
    carrier.forEach(function (el) {
      if (Array.isArray(el.ganglior_events)) events = events.concat(el.ganglior_events);
      else eventsAbsentIn++;
    });
    events.sort(function (a, b) {
      var ka = a && typeof a.tMs === 'number' && isFinite(a.tMs) ? a.tMs : null;
      var kb = b && typeof b.tMs === 'number' && isFinite(b.tMs) ? b.tMs : null;
      if (ka === null || kb === null) return ka === null && kb === null ? 0 : ka === null ? 1 : -1;
      return ka - kb;
    });
    var views = carrier.map(motionReviewSummary);
    // THE SESSION ON SCREEN is the latest DATED one. With no dated session it is the first stored.
    var shown = 0,
      best = null;
    views.forEach(function (v, i) {
      if (typeof v.t0Ms === 'number' && isFinite(v.t0Ms) && (best === null || v.t0Ms > best)) {
        best = v.t0Ms;
        shown = i;
      }
    });
    // 4 · provenance, kernel and events are handed back VERBATIM — the view's provenance IS the export's.
    return {
      ok: true,
      reviewMode: true,
      node: node,
      elements: carrier,
      views: views,
      shown: shown,
      view: views[shown],
      events: events,
      eventsAbsentIn: eventsAbsentIn,
      provenance: (json.schema && json.schema.provenance) || null,
      generated: (json.schema && json.schema.generated) || json.generated || null,
      derivedFrom: (json.schema && json.schema.derivedFrom) || null,
      kernel: json.kernel || null,
      multiNight: multi,
      scrubbed: !!(json.schema && json.schema.scrubbed),
      raw: json
    };
  }

  // ─── public API (dual-mode: window attach for classic co-load + ESM tail) ───
  global.MOTIONDSP = {
    loadOwnExport: motionLoadOwnExport,
    reviewSummary: motionReviewSummary,
    parseSensorXYZ: parseSensorXYZ,
    parseAccSeams: parseAccSeams,
    attachAccSeams: attachAccSeams,
    placeRecordedAccSeams: placeRecordedAccSeams,
    streamKindFromHeader: streamKindFromHeader,
    streamKindFromName: streamKindFromName,
    bodyPosition: bodyPosition,
    postureRuns: postureRuns,
    classifyGravity: classifyGravity,
    stuckAxes: stuckAxes,
    axisStuckRefusal: axisStuckRefusal,
    actigraphy: actigraphy,
    respiratoryEffort: respiratoryEffort,
    respiratoryRate: respiratoryRate,
    motionSQI: motionSQI,
    compute: compute,
    genSyntheticACC: genSyntheticACC,
    /* EXPORT-PATH-UNREACHABLE §8 — found by the new export-bar leg the moment MotionDex's bundle was
       booted in the rig for the first time. `window.MotionDex` published this function as
       `genSynthetic` while `MOTIONDSP` published it ONLY as `genSyntheticACC`, and motiondex-app.js's
       runDemo() calls `MOTIONDSP.genSynthetic` — so the ▶ Demo button had thrown
       "MOTIONDSP.genSynthetic is not a function" since birth. Two namespaces over one function must
       not disagree about its name; aliased rather than renamed so both spellings keep working. */
    genSynthetic: genSyntheticACC,
    buildNodeExport: buildNodeExport,
    signalQuality: motionSignalQuality,
    sqCensus: mdSqCensus,
    SQ_NO_CENSUS: MOTION_SQ_NO_CENSUS,
    buildSeriesExport: motionBuildSeriesExport, // the app's old multi-session wrapper, headless and fixture-backed
    parseMuseMotion: parseMuseMotion,
    parseMuseMotionRuns: parseMuseMotionRuns,
    parseTimestamp: parseTimestamp
  };
  global.MotionDex = global.MotionDex || {
    compute: compute,
    parseSensorXYZ: parseSensorXYZ,
    parseMuseMotion: parseMuseMotion,
    genSynthetic: genSyntheticACC,
    buildNodeExport: buildNodeExport,
    signalQuality: motionSignalQuality,
    sqCensus: mdSqCensus,
    SQ_NO_CENSUS: MOTION_SQ_NO_CENSUS,
    buildSeriesExport: motionBuildSeriesExport,
    _build: buildNodeExport
  };
  global.MotionDex.scrubExport = function (env) {
    if (global.DexExport && typeof global.DexExport.scrubExport === 'function') return global.DexExport.scrubExport(env);
    if (typeof global.dexScrubExport === 'function') return global.dexScrubExport(env);
    // No scrub, no export: the full envelope must not leave under the name of a scrubbed one.
    throw new Error('MotionDex export refused: the shared scrub did not load.');
  };
})(window);

// ESM-MIGRATION: MotionDex is ESM-from-birth (fan-out complete). The IIFE above attaches
// window.MOTIONDSP / window.MotionDex (the external node API + every classic co-load consumer —
// the orchestrators + both test runners, which classic-load this file via build-core.js `classicify`).
// These re-exports let the owned ESM bundle's motiondex-app.js `import { MOTIONDSP, MotionDex }`.
export const MOTIONDSP = window.MOTIONDSP;
export const MotionDex = window.MotionDex;
