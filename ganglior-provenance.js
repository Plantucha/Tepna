/* ═════════════════════════════════════════════════════════════════
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
   Ganglior · EXPORT PROVENANCE  (ganglior-provenance.js)          [R1]
   ─────────────────────────────────────────────────────────────────
   Makes every export attributable to the exact CODE + INPUTS that
   produced it — the root blocker the audit (R1) flagged: "code must
   reproduce outputs."  100% local, no network, self-contained. Load
   this FIRST in every Dex src.html (before the DSP/app scripts) so the
   read-hook is installed before any file is ingested.

   What it stamps (splice GangliorProvenance.stamp() into schema.provenance):
     • buildHash — SHA-256[0:12] of the running bundle's source, INTENDED to be
       the immutable `<script type="__bundler/template">` (the pristine pre-bundle
       HTML). ⚠️ REALITY (verified June 2026): in a bundled app the inliner's
       loader `document.documentElement.replaceWith()`s the whole DOM during
       unpack, so by the time this module (eval'd from the manifest) computes the
       hash, the template script is ALREADY GONE — querySelector returns null and
       buildSource() falls through to the fallback (inline <script>/<style> text,
       then outerHTML). The eval'd app code is NOT inline <script>, so at runtime
       buildHash effectively fingerprints the tiny bundler BOOTSTRAP + whatever
       <style> is in the DOM — a COARSE skeleton hash that does NOT move for
       .src.html markup, app-JS, or shared-module changes. Do not read it as a
       code fingerprint. It is internally consistent (verify-provenance loads each
       bundle in an iframe and reads THIS same runtime value, and fixtures stamp
       it), so the gate self-agrees — but it only proves "an export came from A
       build of this app," nothing finer.
       The real EXECUTED-CODE fingerprint is manifestHash (SHA-256[0:12] of the
       bundle FILE's `__bundler/manifest`), computed STATICALLY at verification
       time by verify-provenance.html (the runtime can't: the loader strips the
       manifest too). It moves whenever any bundled module changes. Behavior is
       gated separately by Dex-Test-Suite.html. See GENERATOR-FOLLOWUPS-BRIEF §1.
     • inputs[] — { name, bytes, lastModifiedMs(floating), sha256[0:16] } for
       every file FileReader touched this session, captured via a passive hook
       that does NOT change read behaviour. Dedupes by name|size|mtime. An app takes
       a file back at Stop or Clear, so an export names no file that it did not use.
       ⚠️ `name` is PHI-SCRUBBED (EXPORT-IDENTITY-FOLLOWUPS-2026-06-29 §2): only
       the diagnostic vendor family + lane tag + ext survive (e.g.
       "Jane_Smith_2026-06-12_RR.txt" → "RR.txt", "Polar_H10_AAAAAAAA_…_RR.txt"
       → "polar_RR.txt"). The raw name never reaches an export; the dedupe KEY
       still uses it (internal only). bytes/mtime/sha256 were already identity-free.
     • inputsNotCompared — how many Files have the name, size and mtime of an input
       above, and no comparison of content says whether they are a further input. The
       key is absent when there is none.
     • generated — export wall-clock ISO (a real instant; fine for provenance).

   Clock Contract note: lastModifiedMs is converted to FLOATING wall-clock ms
   (subtract the local tz offset), consistent with the rest of the suite, so
   provenance is viewer-timezone-independent too.
   ═════════════════════════════════════════════════════════════════ */
(function () {
  if (window.GangliorProvenance) return;
  var enc = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
  var _log = []; // one entry per File: { key, kind, hash, rec }
  var _noted = new WeakMap(); // File → its entry
  var _back = new WeakMap(); // File → the turn in which an app took it back
  var _turn = 0, // counts the calls that take files back
    _allBack = 0; // the turn of the last Clear
  var _buildHash = null,
    _buildPromise = null;

  function hex(buf) {
    var b = new Uint8Array(buf),
      s = '';
    for (var i = 0; i < b.length; i++) {
      s += (b[i] < 16 ? '0' : '') + b[i].toString(16);
    }
    return s;
  }

  function sha256(data) {
    try {
      if (!(window.crypto && crypto.subtle && crypto.subtle.digest)) return Promise.resolve(null);
      var bytes;
      if (typeof data === 'string') bytes = enc ? enc.encode(data) : null;
      else if (data instanceof ArrayBuffer) bytes = data;
      else if (data && data.buffer)
        bytes = data.buffer; // typed array
      else if (data != null) bytes = enc ? enc.encode(String(data)) : null;
      if (!bytes) return Promise.resolve(null);
      return crypto.subtle.digest('SHA-256', bytes).then(hex, function () {
        return null;
      });
    } catch {
      return Promise.resolve(null);
    }
  }

  // real instant → FLOATING wall-clock ms (Clock Contract)
  function floatMs(inst) {
    try {
      return inst - new Date(inst).getTimezoneOffset() * 60000;
    } catch {
      return null;
    }
  }

  // immutable build source: the bundler template IF present, else the code.
  // ⚠️ At runtime in a bundled app the template script is gone (loader
  // replaceWith's the DOM before this runs) → this returns the FALLBACK, which
  // fingerprints the bootstrap, not the app. See module header. The intended
  // template-hash + the executed-code manifestHash are computed statically by
  // verify-provenance.html from the bundle FILE.
  function buildSource() {
    try {
      var tpl = document.querySelector('script[type="__bundler/template"]');
      if (tpl && tpl.textContent) return tpl.textContent;
      var parts = [];
      document.querySelectorAll('script').forEach(function (s) {
        if (!s.src) parts.push(s.textContent || '');
      });
      document.querySelectorAll('style').forEach(function (s) {
        parts.push(s.textContent || '');
      });
      if (parts.length) return parts.join('\n');
    } catch {}
    try {
      return document.documentElement.outerHTML;
    } catch {
      return '';
    }
  }

  function buildHash() {
    if (_buildHash) return Promise.resolve(_buildHash);
    if (_buildPromise) return _buildPromise;
    // An empty source is an unreadable one: SHA-256 of '' is a real digest (e3b0c44298fc), and it would stamp
    // every empty read as one build (Tern batch 85 I1). Absent stays null.
    var src = buildSource();
    if (!src) {
      _buildPromise = Promise.resolve(null);
      return _buildPromise;
    }
    _buildPromise = sha256(src).then(function (h) {
      _buildHash = h ? h.slice(0, 12) : null;
      return _buildHash;
    });
    return _buildPromise;
  }
  // compute once, early, off the pristine DOM
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', buildHash, { once: true });
  else buildHash();

  /* ──────────────────────────────────────────────────────────────────────
   * EXPORT-IDENTITY-FOLLOWUPS-2026-06-29 §2 — PHI scrub on inputs[].name.
   * The parent EXPORT-IDENTITY scrubbed SignalFrame.provenance.files at the
   * adapter ingest boundary, but the FileReader/Blob read-hook below also
   * captured file.name VERBATIM into schema.provenance.inputs[].name — a SECOND
   * pipe carrying a PHI name ("Jane_Smith_…_RR.txt") or a device serial
   * ("Polar_H10_AAAAAAAA_…") into every REAL app export. Decision: SCRUB (not
   * drop, not hash) so the exported name keeps its DIAGNOSTIC value (vendor
   * family + lane tag + ext) while shedding identity — a byte-FAITHFUL MIRROR of
   * SignalFrame.scrubFilename. signal-frame.js is loose-loaded (Data Unifier /
   * OverDex / test pages), NOT bundled into a node shell, so it can't be called
   * here; mirror it like parseTimestamp (a Dex-Test-Suite source-mirror group
   * pins the two copies byte-identical). The DEDUPE key still uses the RAW name
   * (internal only, never exported), so dedup precision is unchanged.
   * ────────────────────────────────────────────────────────────────────── */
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

  /* One entry of `_log` is one File. `stamp` makes the list from the entries, so an app can take a File back
     and the others stay as they are. An entry holds no File: `_noted` leads from the File to its entry.
     content absent → the record says WHY the digest is null (`not-hashed`; the File is not read a second
     time). opts.origin 'generated' marks a File the app built itself: its mtime is the build time, so it is
     written as null beside `origin` (Tern batch 85 L1, I3). */
  function noteInput(file, content, opts) {
    _note(file, content, opts, _turn);
  }
  /* `turn` is the turn in which the read began. A read that began before its File was taken back adds nothing. */
  function _note(file, content, opts, turn) {
    try {
      if (!file || turn < _allBack) return;
      /* One File is read more than once, by FileReader and by Blob.text(), and stays one input. Two File
         objects with one name, size and modified time can be two files: a copy tool writes such pairs. */
      var isObject = typeof file === 'object';
      if (isObject && (_noted.has(file) || turn < _back.get(file))) return;
      var generated = !!opts && opts.origin === 'generated';
      var e = {
        key: (file.name || '?') + '|' + (file.size || 0) + '|' + (file.lastModified || 0), // RAW name — internal dedupe only, never exported. absence-ok: a key part, not a value
        kind: typeof content === 'string' ? 'text' : 'bytes',
        hash: null,
        rec: {
          name: scrubFilename(file.name), // §2: PHI-scrubbed before it can reach an export
          bytes: file.size != null ? file.size : null,
          lastModifiedMs: !generated && file.lastModified ? floatMs(file.lastModified) : null,
          sha256: null
        }
      };
      if (generated) e.rec.origin = 'generated';
      e.rec.sha256Reason = content == null ? 'not-hashed' : 'pending';
      _log.push(e);
      if (isObject) _noted.set(file, e);
      if (content == null) return;
      sha256(content).then(function (h) {
        e.hash = h;
        if (h) {
          e.rec.sha256 = h.slice(0, 16);
          delete e.rec.sha256Reason;
        } else e.rec.sha256Reason = 'unavailable';
      });
    } catch {}
  }
  /* The files that gave nothing to the page, after Stop. The same File can come in again with a new read. */
  function takeBack(files) {
    _turn++;
    Array.prototype.forEach.call(files || [], function (f) {
      var e = _noted.get(f);
      _noted.delete(f);
      _back.set(f, _turn);
      if (e) _log.splice(_log.indexOf(e), 1);
    });
  }
  /* Clear: the page holds nothing, so no file is behind an export. */
  function takeBackAll() {
    _allBack = ++_turn;
    _log = [];
    _noted = new WeakMap();
  }
  /* Is this File one that the record holds already? An equal hash of any kind says yes. A different hash
     says no only against a read of the SAME kind: a text read and a byte read of one file can hash apart
     (a byte-order mark). So the files of one key are at least as many as the different hashes of one
     kind. A File gets an entry only when that number passes the entries of the key. Each File with no
     answer is counted in `open`, and `stamp` gives the total as `inputsNotCompared`. The files are judged
     in the order they came, whatever digest landed first. */
  function _inputs() {
    var known = {},
      first = [],
      twins = [],
      open = 0;
    _log.forEach(function (e) {
      var k = known[e.key],
        h = e.hash;
      if (!k) {
        k = known[e.key] = { rec: e.rec, text: {}, bytes: {}, entries: 1 };
        first.push(Object.assign({}, e.rec));
        if (h) k[e.kind][h] = true;
        return;
      }
      if (!h) {
        open++;
        return;
      }
      var held = k.text[h] || k.bytes[h];
      k[e.kind][h] = true;
      if (held) return;
      if (Object.keys(k[e.kind]).length <= k.entries) {
        open++;
        return;
      }
      k.entries++;
      var twin = Object.assign({}, k.rec, { sha256: h.slice(0, 16) });
      delete twin.sha256Reason;
      twins.push(twin);
    });
    return { list: first.concat(twins), open: open };
  }

  // Passive FileReader hook — records the File + its decoded result as a side
  // effect of the read the app already performs. Never alters behaviour.
  try {
    ['readAsText', 'readAsArrayBuffer'].forEach(function (m) {
      var orig = FileReader.prototype[m];
      if (!orig || orig._gpWrapped) return;
      var wrapped = function (file) {
        try {
          var self = this,
            turn = _turn;
          self.addEventListener(
            'load',
            function () {
              try {
                _note(file, self.result, null, turn);
              } catch {}
            },
            { once: true }
          );
        } catch {}
        return orig.apply(this, arguments);
      };
      wrapped._gpWrapped = true;
      FileReader.prototype[m] = wrapped;
    });
  } catch {}

  // Passive Blob hook — captures nodes that ingest via Blob.text() / Blob.arrayBuffer()
  // instead of FileReader (PpgDex's f.text(), other large text reads). Only Files with
  // a name are recorded; anonymous app-made blobs (e.g. export downloads) are skipped.
  try {
    ['text', 'arrayBuffer'].forEach(function (m) {
      var orig = Blob.prototype[m];
      if (!orig || orig._gpWrapped) return;
      var wrapped = function () {
        var p = orig.apply(this, arguments);
        try {
          var self = this,
            turn = _turn;
          if (self instanceof File && self.name)
            p.then(
              function (res) {
                try {
                  _note(self, res, null, turn);
                } catch {}
              },
              function () {}
            );
        } catch {}
        return p;
      };
      wrapped._gpWrapped = true;
      Blob.prototype[m] = wrapped;
    });
  } catch {}

  window.GangliorProvenance = {
    // Synchronous snapshot for splicing into an export's schema. buildHash is
    // resolved well before any user-triggered export (it runs at load), and
    // input hashes resolve during analysis — both ready by export time.
    stamp: function () {
      // COPIES: a record still being digested must not change under an export that already holds it, and a
      // digest in flight reads `sha256Reason: 'pending'`, never a bare null (Tern batch 85 L2).
      var ins = _inputs();
      var out = { buildHash: _buildHash, generated: new Date().toISOString(), inputs: ins.list };
      if (ins.open) out.inputsNotCompared = ins.open;
      return out;
    },
    buildHash: buildHash, // async → resolves to the hash (for tests/CI)
    noteInput: noteInput, // manual hook if an app ingests outside FileReader
    takeBack: takeBack, // Stop: the files that gave nothing to the page
    takeBackAll: takeBackAll // Clear: each file
  };
})();
