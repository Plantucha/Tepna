/*
 * tools/build-core.js — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 *
 * OWN-THE-BUILD-2026-06-30-BRIEF Part A — the deterministic, dependency-free build CORE.
 *
 * WHAT THIS IS. A pure string -> string bundler. Given a `.src.html` plus the text of every
 * external `*.js` / `*.css` it references, it returns a standalone PLAIN-INLINE `Foo.html`:
 * each `<script src="X">` becomes `<script data-inline-src="X">…code…</script>` and each
 * `<link rel="stylesheet" href="Y">` becomes `<style data-inline-src="Y">…css…</style>`, in
 * the SAME source order. No gzip, no base64, no random UUID keys, no unpack bootstrap — the
 * code ships as readable text, so the output is byte-deterministic and trivially auditable, and
 * a plain-inline bundle is behaviourally identical to the served `.src.html` (the app's dev form).
 *
 * WHY A CORE (A.1b). The agent executing the brief has NO Node in-session; it drives JS in a
 * browser sandbox. CI drives Node. So ALL transformation + hashing lives HERE (no fs / path /
 * require / import, no DOM, no crypto.subtle) and two THIN runners wrap it — `tools/build.mjs`
 * (Node CLI, does file IO) and `tools/build.html` / run_script (browser, does file IO). Both call
 * this same core, so the agent-built and CI-built bundles are byte-identical by construction
 * (the manifest-gate.js dual-runner pattern). Hashing is a PURE-JS synchronous SHA-256 (no
 * crypto.subtle — it is async and absent from the opaque-origin sandbox / node:vm), so the core
 * runs anywhere a plain JS engine does.
 *
 * manifestHash (A.3). The plain-inline executed-code identity = SHA-256[0:12] over the SORTED
 * list of `logicalName \0 sha256(assetText)` for EVERY inlined block — external assets AND the
 * inline shell <script>/<style> blocks (tagged `data-inline-src="inline:script:N"` etc.), so it
 * is a true whole-executed-code fingerprint (it also absorbs the retired buildHash's job). It is
 * computed by re-extracting the FINAL bundle text with the SAME extractor manifest-gate.js uses,
 * so page + Node + this core cannot disagree. Deterministic: a pure function of the shipped
 * JS/CSS, moving ONLY on a real code change.
 */
(function (root) {
  'use strict';

  /* ── Pure-JS SHA-256 (synchronous; UTF-8) ─────────────────────────────────────────────────
     Classic FIPS-180-4 implementation over bytes. Returns lowercase 64-hex. The manifestHash
     convention slices to 12. Byte-identical to crypto.subtle('SHA-256', utf8Bytes) — the browser
     driver cross-checks this against manifest-gate.js's async path before any hash is trusted. */
  var K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];

  function utf8Bytes(str) {
    // Encode a JS string to UTF-8 bytes without TextEncoder (present in Node+browser, but keep
    // the core dependency-free and identical everywhere). Handles the full BMP + surrogate pairs.
    var out = [],
      i,
      c;
    for (i = 0; i < str.length; i++) {
      c = str.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) {
        out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
        var c2 = str.charCodeAt(i + 1);
        if (c2 >= 0xdc00 && c2 <= 0xdfff) {
          var cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
          out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
          i++;
        } else {
          out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
        }
      } else {
        out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
      }
    }
    return out;
  }

  function sha256words(str) {
    var bytes = utf8Bytes(str);
    var h0 = 0x6a09e667,
      h1 = 0xbb67ae85,
      h2 = 0x3c6ef372,
      h3 = 0xa54ff53a,
      h4 = 0x510e527f,
      h5 = 0x9b05688c,
      h6 = 0x1f83d9ab,
      h7 = 0x5be0cd19;
    var l = bytes.length,
      bitLenHi = Math.floor(l / 0x20000000),
      bitLenLo = (l << 3) >>> 0;
    // pad
    bytes = bytes.slice();
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) bytes.push(0);
    bytes.push((bitLenHi >>> 24) & 0xff, (bitLenHi >>> 16) & 0xff, (bitLenHi >>> 8) & 0xff, bitLenHi & 0xff);
    bytes.push((bitLenLo >>> 24) & 0xff, (bitLenLo >>> 16) & 0xff, (bitLenLo >>> 8) & 0xff, bitLenLo & 0xff);

    var w = new Array(64),
      a,
      b,
      c,
      d,
      e,
      f,
      g,
      hh,
      t1,
      t2,
      i,
      j;
    function rotr(x, n) {
      return (x >>> n) | (x << (32 - n));
    }
    for (i = 0; i < bytes.length; i += 64) {
      for (j = 0; j < 16; j++) {
        w[j] = (bytes[i + j * 4] << 24) | (bytes[i + j * 4 + 1] << 16) | (bytes[i + j * 4 + 2] << 8) | bytes[i + j * 4 + 3];
        w[j] = w[j] >>> 0;
      }
      for (j = 16; j < 64; j++) {
        var s0 = rotr(w[j - 15], 7) ^ rotr(w[j - 15], 18) ^ (w[j - 15] >>> 3);
        var s1 = rotr(w[j - 2], 17) ^ rotr(w[j - 2], 19) ^ (w[j - 2] >>> 10);
        w[j] = (w[j - 16] + s0 + w[j - 7] + s1) >>> 0;
      }
      a = h0;
      b = h1;
      c = h2;
      d = h3;
      e = h4;
      f = h5;
      g = h6;
      hh = h7;
      for (j = 0; j < 64; j++) {
        var S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        var ch = (e & f) ^ (~e & g);
        t1 = (hh + S1 + ch + K[j] + w[j]) >>> 0;
        var S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        var maj = (a & b) ^ (a & c) ^ (b & c);
        t2 = (S0 + maj) >>> 0;
        hh = g;
        g = f;
        f = e;
        e = (d + t1) >>> 0;
        d = c;
        c = b;
        b = a;
        a = (t1 + t2) >>> 0;
      }
      h0 = (h0 + a) >>> 0;
      h1 = (h1 + b) >>> 0;
      h2 = (h2 + c) >>> 0;
      h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0;
      h5 = (h5 + f) >>> 0;
      h6 = (h6 + g) >>> 0;
      h7 = (h7 + hh) >>> 0;
    }
    return [h0, h1, h2, h3, h4, h5, h6, h7];
  }

  function sha256hex(str) {
    var w = sha256words(str),
      out = '';
    for (var i = 0; i < 8; i++) out += ('00000000' + (w[i] >>> 0).toString(16)).slice(-8);
    return out;
  }

  /* ── SHA-256 → base64 (the CSP hash form: `'sha256-<base64>'`) ──────────────────────────────────
     SECURITY-CSP-STRICT-SCRIPT-SRC Phase 3. The browser compares this against the base64 SHA-256 of
     each inline <script>'s exact text content, so the digest MUST be over the same bytes. Pure-JS
     base64 (no Buffer/atob) keeps the core dependency-free + identical in Node and the sandbox. */
  var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  function sha256base64(str) {
    var w = sha256words(str),
      bytes = [];
    for (var i = 0; i < 8; i++) bytes.push((w[i] >>> 24) & 0xff, (w[i] >>> 16) & 0xff, (w[i] >>> 8) & 0xff, w[i] & 0xff);
    var out = '';
    for (var j = 0; j < bytes.length; j += 3) {
      var b0 = bytes[j],
        b1 = j + 1 < bytes.length ? bytes[j + 1] : 0,
        b2 = j + 2 < bytes.length ? bytes[j + 2] : 0;
      out += B64[b0 >> 2] + B64[((b0 & 3) << 4) | (b1 >> 4)] + (j + 1 < bytes.length ? B64[((b1 & 15) << 2) | (b2 >> 6)] : '=') + (j + 2 < bytes.length ? B64[b2 & 63] : '=');
    }
    return out;
  }

  /* ── Plain-inline asset extraction (THE shared contract with manifest-gate.js) ──────────────
     Every executed block in a plain-inline bundle carries `data-inline-src`: external files by
     their path, inline shell blocks by a synthetic ordinal name. These two regexes are the
     canonical extractor; manifest-gate.js's plain-inline branch mirrors them byte-for-byte. */
  var INLINE_SCRIPT_RE = /<script\b[^>]*\bdata-inline-src="([^"]*)"[^>]*>([\s\S]*?)<\/script>/gi;
  var INLINE_STYLE_RE = /<style\b[^>]*\bdata-inline-src="([^"]*)"[^>]*>([\s\S]*?)<\/style>/gi;

  function plainInlineAssets(bundleText) {
    var assets = [],
      m;
    INLINE_SCRIPT_RE.lastIndex = 0;
    while ((m = INLINE_SCRIPT_RE.exec(bundleText)) !== null) assets.push({ name: m[1], text: m[2] });
    INLINE_STYLE_RE.lastIndex = 0;
    while ((m = INLINE_STYLE_RE.exec(bundleText)) !== null) assets.push({ name: m[1], text: m[2] });
    return assets;
  }

  // A plain-inline bundle iff it carries at least one data-inline-src block AND no legacy
  // __bundler/manifest (the dual-branch discriminator manifest-gate.js also uses).
  function isPlainInline(bundleText) {
    return typeof bundleText === 'string' && /\bdata-inline-src="/.test(bundleText) && !/<script type="__bundler\/manifest">/.test(bundleText);
  }

  /* ── CSP strict script-src (SECURITY-CSP-STRICT-SCRIPT-SRC Phase 3) ──────────────────────────────
     After inlining, EVERY executable block is an inline <script> (external files became
     `<script data-inline-src="path">…</script>` with no src attr; shell blocks became
     `inline:script:N`). Dropping 'unsafe-inline' from script-src means each must carry a
     `'sha256-<base64>'` matching its EXACT text content. We hash every inline script body, de-dup
     (identical shared modules hash once) + SORT (determinism → `build --check` byte-stable), and
     substitute the sorted list into the `__DEX_SCRIPT_HASHES__` placeholder the .src.html CSP <meta>
     carries. Deterministic in → deterministic out. Non-executed JSON data-islands hash too (harmless:
     the browser just never needs those hashes). The CSP <meta> is HTML shell, not an inlined asset,
     so this does NOT move manifestHash. */
  var SCRIPT_HASH_PLACEHOLDER = '__DEX_SCRIPT_HASHES__';
  function scriptSrcHashes(bundleText) {
    var set = {},
      m;
    INLINE_SCRIPT_RE.lastIndex = 0;
    while ((m = INLINE_SCRIPT_RE.exec(bundleText)) !== null) set["'sha256-" + sha256base64(m[2]) + "'"] = true;
    return Object.keys(set).sort();
  }
  function applyScriptHashes(bundleText) {
    if (bundleText.indexOf(SCRIPT_HASH_PLACEHOLDER) < 0) return bundleText;
    return bundleText.replace(SCRIPT_HASH_PLACEHOLDER, scriptSrcHashes(bundleText).join(' '));
  }

  // manifestHash from FINAL bundle text — SYNC twin of manifest-gate.js's async plain-inline branch.
  function manifestHashFromInline(bundleText) {
    var assets = plainInlineAssets(bundleText);
    var parts = [];
    for (var i = 0; i < assets.length; i++) parts.push(assets[i].name + '\u0000' + sha256hex(assets[i].text));
    parts.sort();
    return sha256hex(parts.join('\n')).slice(0, 12);
  }

  /* ── Ref scan — which external files a `.src.html` pulls in (so the runner knows what to read) ─
     Only same-origin relative paths (never data: / http(s): / //). Returns { scripts, styles }
     preserving source order (deduped is NOT done — order + repeats mirror the src exactly). */
  function isLocalRef(p) {
    return !!p && !/^(?:[a-z]+:)?\/\//i.test(p) && !/^data:/i.test(p) && !/^#/.test(p);
  }

  /* ── THE ONE TAG READER. Each rule for `src`, `href`, `rel` and `type` reads the attribute list that this
     function returns, and no rule matches a pattern against the raw tag. A pattern for each spelling let
     the next spelling through: a `>` inside a quoted value ended the tag early, and `src="…"` inside a
     single-quoted value read as a source. It reads the HTML attribute syntax: a value in double quotes, in
     single quotes or with no quotes, a name with no value, and space around `=`.
     → { kind, open, end, attrs: [{ name, value, quote, at, to }] }; `at` and `to` are offsets in `open`,
     `value` is null for a name with no value, and `end` is the index after the `>`. */
  function readTag(html, start) {
    var head = /^<\/?([a-z][^\s/>]*)/i.exec(html.slice(start, start + 64));
    var attrRe = /[\s/]*(?:(>)|([^\s/>=][^\s/>=]*|=[^\s/>=]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>][^\s>]*)))?)/g;
    var attrs = [],
      m;
    attrRe.lastIndex = start + head[0].length;
    for (m = attrRe.exec(html); m !== null; m = attrRe.exec(html)) {
      if (m[1]) return { kind: head[1].toLowerCase(), open: html.slice(start, attrRe.lastIndex), end: attrRe.lastIndex, attrs: attrs };
      var quote = m[3] != null ? '"' : m[4] != null ? "'" : '';
      var value = m[3] != null ? m[3] : m[4] != null ? m[4] : m[5] != null ? m[5] : null;
      attrs.push({ name: m[2].toLowerCase(), value: value, quote: quote, at: m.index - start, to: attrRe.lastIndex - start });
    }
    throw new Error('build: unterminated <' + head[1].toLowerCase() + '> open tag at ' + start);
  }
  function attrOf(tag, name) {
    for (var i = 0; i < tag.attrs.length; i++) if (tag.attrs[i].name === name) return tag.attrs[i];
    return null;
  }
  // The one accepted spelling of a reference: a local path in double quotes. → the path, or null.
  function plainRef(attr) {
    return attr && attr.quote === '"' && isLocalRef(attr.value) ? attr.value : null;
  }
  function isStylesheet(tag) {
    var rel = attrOf(tag, 'rel');
    return tag.kind === 'link' && !!rel && /(^|\s)stylesheet(\s|$)/i.test(rel.value || '');
  }
  function isModule(tag) {
    var type = attrOf(tag, 'type');
    return !!type && /^\s*module\s*$/i.test(type.value || '');
  }
  /* `<!--` and then `<script` in a script body: a browser steps over the next end tag, so the block runs on
     past the text that each reader here hashes. A `-->` between the two closes that state. */
  function refuseNestedScript(name, text) {
    if (/<!(?=--)(?:(?!-->)[\s\S])*?<script[\s/>]/i.test(text)) throw new Error('build: ' + name + ' holds "<!--" and then "<script" \u2014 a browser does not end the block at the next end tag');
  }
  function refuseOpenQuote(tag) {
    for (var i = 0; i < tag.attrs.length; i++) if (/["'=<]/.test(tag.attrs[i].name)) throw new Error('build: ' + tag.open + ' has a quote that does not close');
  }
  /* Each other tag, also an end tag. It is read to its end, so a `<!--` or a `<script` inside one of its values
     is no markup. A browser reads the content of TEXT_ELEMENT_RE as text and ends it at the first end tag. The
     builder reads that text ALONE first: a comment, a quote or a script that does not close there stops the
     build, because it would hide the live tags after the end tag. The text of a <title> or a <textarea> is markup
     inside an <svg>. This reader keeps no parent, so a comment or one of the three tags there stops the build. */
  var TEXT_ELEMENT_RE = /^(?:title|textarea|noscript|iframe|xmp|noembed|noframes|plaintext)$/;
  function skipOther(html, tag, isEnd) {
    refuseOpenQuote(tag);
    if (isEnd || !TEXT_ELEMENT_RE.test(tag.kind)) return tag.end;
    var text = html.slice(tag.end).split(new RegExp('</' + tag.kind + '[\\s/>]', 'i'))[0];
    if (/^t/.test(tag.kind) && /<(?:!--|(?:script|style|link)[\s/>])/i.test(text))
      throw new Error('build: the text of ' + tag.open + ' holds markup \u2014 a browser reads it as text or as a tag, by the parent');
    try {
      eachTag(text, function () {});
    } catch (e) {
      throw new Error('build: the text of ' + tag.open + ' ends at the first end tag, and a part of it does not close there \u2014 ' + e.message);
    }
    return tag.end;
  }
  /* Each <script>, <style> and <link> of the source, in order. A script or style tag also carries `body` and
     `close`, the index after its end tag. The scan continues after that end tag, so a tag inside a string
     of app code is never read, and it steps over a comment. A browser also ends a comment at `<!-->`,
     `<!--->` and `--!>`, and a tag after one of them is live. The tag name ends at a space, a `/` or a
     `>`, so `<style-guide>` is no style.
     It reads each other tag to its end (`skipOther`), because `<!--` starts a comment only in plain content.
     A `<![` section stops the build. */
  function eachTag(html, visit) {
    var markRe = /<!--(?:-?>|[\s\S]*?--!?>)|<!--|<!\[|<[!?][^>]*>|<\/?[a-z]/gi,
      m;
    for (m = markRe.exec(html); m !== null; m = markRe.exec(html)) {
      if (m[0] === '<!--') throw new Error('build: the comment at ' + m.index + ' does not close \u2014 a browser reads no tag after it');
      if (m[0] === '<![') throw new Error('build: a "<![" section at ' + m.index + ' is not read \u2014 it can hide a tag');
      if (/^<[!?]/.test(m[0])) continue;
      var tag = readTag(html, m.index);
      tag.start = m.index;
      tag.close = tag.end;
      if (m[0].charAt(1) === '/' || !/^(?:script|style|link)$/.test(tag.kind)) {
        markRe.lastIndex = skipOther(html, tag, m[0].charAt(1) === '/');
        continue;
      }
      if (tag.kind !== 'link') {
        var cm = html.slice(tag.end).match(new RegExp('</' + tag.kind + '\\s*>', 'i'));
        if (!cm) throw new Error('build: unterminated <' + tag.kind + '> element at ' + tag.start);
        tag.body = html.slice(tag.end, tag.end + cm.index);
        tag.close = tag.end + cm.index + cm[0].length;
        if (tag.kind === 'script') refuseNestedScript(tag.open, tag.body);
      }
      visit(tag);
      markRe.lastIndex = tag.close;
    }
  }

  function scanRefs(srcHtml) {
    var scripts = [],
      styles = [];
    eachTag(srcHtml, function (tag) {
      var ref = plainRef(attrOf(tag, tag.kind === 'script' ? 'src' : 'href'));
      if (ref && tag.kind === 'script') scripts.push(ref);
      if (ref && isStylesheet(tag)) styles.push(ref);
    });
    return { scripts: scripts, styles: styles };
  }

  /* ── ESM bundling (ESM-MIGRATION Phase 1) ────────────────────────────────────────────────────
     A `<script type="module" src="X">` ref in a `.src.html` marks X as an ES module. The owned build
     resolves the sibling import/export graph and inlines EACH module as its OWN classic block with the
     ORIGINAL name preserved — so manifest-gate.js's computeHash denylist still classifies `-render`/
     `-app`/`-profile` as display and `-dsp`/`-registry` as compute (a single combined block would
     collapse that distinction and falsely move computeHash on every render edit). The blocks are wired
     through a shared, idempotent module registry (webpack/rollup classic-output shape): each module runs
     in its own function scope (so per-module `const $`/`mean`/`clamp` never collide), `import`/`export`
     become `__require`/`__exports`, and the root module(s) trigger `__require` after every block has run.
     Output carries NO network edge and NO `<script type="module">` (which fails under file:// — the
     LOCAL-DOWNLOAD-FILE-URL-FIX / opaque-origin wall). Each module tag is rewritten to a classic
     `<script src>` here, then the normal build() pass inlines it verbatim. The DSP + registry stay
     classic <script> refs (co-loaded raw by the orchestrators + both test runners), untouched. */
  var ESM_IMPORT_NAMED = /^[ \t]*import[ \t]*\{[ \t]*([^}]*?)[ \t]*\}[ \t]*from[ \t]*['"]\.\/([^'"]+)['"];?[ \t]*$/gm;
  var ESM_IMPORT_SIDE = /^[ \t]*import[ \t]*['"]\.\/([^'"]+)['"];?[ \t]*$/gm;
  var ESM_EXPORT_CONST = /^[ \t]*export[ \t]+const[ \t]+([A-Za-z_$][\w$]*)[ \t]*=/gm;
  var ESM_EXPORT_BRACE = /^[ \t]*export[ \t]*\{[ \t]*([^}]*?)[ \t]*\};?[ \t]*$/gm;

  function esmDepsOf(text) {
    var deps = {},
      m;
    ESM_IMPORT_NAMED.lastIndex = 0;
    for (m = ESM_IMPORT_NAMED.exec(text); m !== null; m = ESM_IMPORT_NAMED.exec(text)) deps[m[2]] = 1;
    ESM_IMPORT_SIDE.lastIndex = 0;
    for (m = ESM_IMPORT_SIDE.exec(text); m !== null; m = ESM_IMPORT_SIDE.exec(text)) deps[m[1]] = 1;
    return Object.keys(deps);
  }
  function esmTransformBody(text) {
    return text
      .replace(ESM_IMPORT_NAMED, function (_, names, mod) {
        return 'const { ' + names + " } = __require('" + mod + "');";
      })
      .replace(ESM_IMPORT_SIDE, function (_, mod) {
        return "__require('" + mod + "');";
      })
      .replace(ESM_EXPORT_CONST, function (_, name) {
        return '__exports.' + name + ' =';
      })
      .replace(ESM_EXPORT_BRACE, function (_, names) {
        return names
          .split(',')
          .map(function (n) {
            return n.trim();
          })
          .filter(Boolean)
          .map(function (n) {
            return '__exports.' + n + ' = ' + n + ';';
          })
          .join(' ');
      });
  }
  // Idempotent, self-installing module registry — emitted in EVERY module block so block order is
  // irrelevant (a define never depends on another block having run; only __require does, and that is
  // deferred to the root trigger after all defines). `var ex={};cache[n]=ex;` before run = cycle-safe.
  var ESM_RUNTIME =
    'var __M=(globalThis.__dexEsm=globalThis.__dexEsm||(function(){var reg={},cache={};' +
    'function require(n){if(Object.prototype.hasOwnProperty.call(cache,n))return cache[n];' +
    "var f=reg[n];if(!f)throw new Error('ESM bundle: module not found: '+n);var ex={};cache[n]=ex;f(require,ex);return ex;}" +
    'return{define:function(n,f){reg[n]=f;},require:require};})());';
  function esmWrap(name, body, rootRequires) {
    var out = '(function(){' + ESM_RUNTIME + '__M.define(' + JSON.stringify(name) + ',function(__require,__exports){\n' + esmTransformBody(body) + '\n});';
    if (rootRequires) for (var i = 0; i < rootRequires.length; i++) out += '__M.require(' + JSON.stringify(rootRequires[i]) + ');';
    return out + '})();';
  }
  /* ── classicify (ESM-MIGRATION Phase 2 — the co-load bridge) ─────────────────────────────────
     Turn an ES-module co-load file into a classic-evaluable script for the raw loaders that share a
     global realm (the vm test realm in tests/run-tests.mjs + tools/regen-*, and the browser test
     harness Dex-Test-Suite.html) — none of which can eval a top-level `export`/`import`. A converted
     DSP is DUAL-MODE: it keeps its `(function(global){…})(window)` IIFE + `window.<Node>` attaches
     (so classicify only needs to shed the module syntax), and the ESM app bundle imports its exports.
       import { A, B } from './x.js';  →  const { A, B } = window   (the sibling classic set them)
       import './x.js';               →  (removed — the sibling loads separately in the realm)
       export { A, B };               →  (removed)
       export const/function/… X      →  const/function/… X        (keep the declaration, shed `export`)
     A file with no module syntax passes through UNCHANGED, so a loader may classicify() everything. */
  function classicify(code) {
    return String(code)
      .replace(/^([ \t]*)import\s*\{([^}]*)\}\s*from\s*['"][^'"]+['"];?[ \t]*$/gm, '$1const {$2} = (typeof window !== "undefined" ? window : globalThis);')
      .replace(/^[ \t]*import\s+['"][^'"]+['"];?[ \t]*$/gm, '')
      .replace(/^[ \t]*export\s*\{[^}]*\}\s*;?[ \t]*$/gm, '')
      .replace(/^([ \t]*)export\s+(?=(?:const|let|var|function|class|async)\b)/gm, '$1');
  }

  // Pure (srcHtml, assets) -> { srcHtml, assets }: wrap every ESM module asset, rewrite its tag to
  // classic, and attach the entry trigger (all graph roots) to the LAST module in source order.
  function esmBundle(srcHtml, assets) {
    var mods = [],
      html = '',
      from = 0;
    eachTag(srcHtml, function (tag) {
      var ref = tag.kind === 'script' && isModule(tag) ? plainRef(attrOf(tag, 'src')) : null;
      if (!ref) return;
      mods.push(ref);
      html += srcHtml.slice(from, tag.start) + '<script src="' + ref + '"></script>';
      from = tag.close;
    });
    if (!mods.length) return { srcHtml: srcHtml, assets: assets };
    var imported = {};
    for (var i = 0; i < mods.length; i++) {
      if (!(mods[i] in assets)) throw new Error('build: missing module asset text for "' + mods[i] + '"');
      var deps = esmDepsOf(assets[mods[i]]);
      for (var j = 0; j < deps.length; j++) imported[deps[j]] = 1;
    }
    var roots = mods.filter(function (x) {
      return !imported[x];
    });
    var last = mods[mods.length - 1];
    var out = {};
    for (var k in assets) if (Object.prototype.hasOwnProperty.call(assets, k)) out[k] = assets[k];
    for (var a = 0; a < mods.length; a++) out[mods[a]] = esmWrap(mods[a], assets[mods[a]], mods[a] === last ? roots : null);
    return { srcHtml: html + srcHtml.slice(from), assets: out };
  }

  /* ── The build ──────────────────────────────────────────────────────────────────────────────
     build({ srcHtml, assets }) -> { html, manifestHash, assetNames, inlineCounts }
       srcHtml : the `.src.html` text
       assets  : { '<relative path>': '<file text>' } for every scanRefs() ref
     Deterministic: no timestamps, no random, LF preserved from source. Throws on a missing asset
     or on any inlined text containing the sequence that would terminate its host tag. */
  // Spec-correct RAWTEXT terminators. A <script>/<style> body ends at `</script`/`</style`
  // followed by whitespace, `/`, or `>` (WHATWG). A body carrying one cannot be inlined verbatim
  // (it would close the host tag early). Note: the ESCAPED `<\/script>` (backslash) is NOT a
  // terminator and is correctly ignored — that is exactly why app JS uses it in HTML strings.
  function assertSafe(name, text) {
    if (/<\/script[\s/>]/i.test(text)) throw new Error('build: "' + name + '" contains a </script> terminator — cannot inline verbatim (brief A.2 step 2). Escape as <\\/script>.');
    if (/<\/style[\s/>]/i.test(text)) throw new Error('build: "' + name + '" contains a </style> terminator — cannot inline verbatim (brief A.2 step 2).');
  }
  function assertSafeScript(name, text) {
    assertSafe(name, text);
    refuseNestedScript('"' + name + '"', text);
  }

  /* SINGLE forward pass over the ORIGINAL srcHtml. Each <script>/<style>/<link> in the SOURCE is
     transformed in place; every other byte is copied verbatim (deterministic). Crucially we jump
     tagRe PAST each element we consume, so an inlined asset body is NEVER rescanned — a `<script>`
     / `</script>` STRING LITERAL inside app JS can't be mistaken for real markup (the exact bug a
     naive multi-pass regex bundler hits: it double-tags string literals in already-inlined code). */
  /* ── §📦 VERSION-INTO-BUNDLE — the suite version, projected into presentation anchors ─────────
     Owner-ordered 2026-08-18, un-deferring CLAUDE.md §📦's "version-into-bundle stamping". The whole
     design is one invariant: the stamp may only ever touch bytes OUTSIDE the data-inline-src blocks,
     because manifestHash is a projection of those blocks alone — so a release can restamp the fleet's
     displayed version while moving ZERO manifestHashes and ZERO fixtures. The invariant is enforced BY
     CONSTRUCTION, not by care: every inline asset block is masked out before the regexes run and
     restored after, so a version-shaped string inside app code is unreachable (gate-asserted with a
     decoy in build-core-tests). Anchors, deliberately narrow — the three spots the src.htmls carry:
       <title>… · v<semver></title> · class="logo-sub">v<semver> · class="version-badge">v<semver>
     A bundle without an anchor (the orchestrators) is left byte-identical. No version supplied → no-op:
     the browser lane may lack the manifest, and the node lane's build:check byte-compare then reds the
     divergence rather than letting the lanes drift silently. */
  function projectVersion(html, version) {
    if (typeof html !== 'string' || !version || !/^\d+\.\d+\.\d+$/.test(String(version))) return html;
    var vault = [];
    var mask = function (m) {
      vault.push(m);
      return '\u0000DEXV' + (vault.length - 1) + '\u0000';
    };
    var masked = html.replace(INLINE_SCRIPT_RE, mask).replace(INLINE_STYLE_RE, mask);
    var SEM = 'v\\d+\\.\\d+(?:\\.\\d+)?';
    masked = masked
      .replace(new RegExp('(<title>[^<]*\u00b7\\s*)' + SEM + '(?=[^<]*</title>)'), '$1v' + version)
      .replace(new RegExp('(class="logo-sub">\\s*)' + SEM, 'g'), '$1v' + version)
      .replace(new RegExp('(class="version-badge">\\s*)' + SEM, 'g'), '$1v' + version);
    return masked.replace(/\u0000DEXV(\d+)\u0000/g, function (_m, i) {
      return vault[+i];
    });
  }

  /* ── MEASUREMENT-PROVENANCE-ROADMAP §3 — CODE IDENTITY INTO THE BUNDLE, the version stamp's sibling ──
     A measurement block names the algorithm that produced its number as `code:{manifestHash,computeHash}`
     (measurement-block.js), and the running bundle has no other way to know its own content hash: the
     hash is a function of the inline blocks, so it cannot live INSIDE one. It is projected onto the
     `<html>` tag as `data-manifest-hash` / `data-compute-hash` — outside every inline block by the same
     masking construction as projectVersion, so the stamp is manifestHash-INVARIANT and moves no fixture
     on its own (gate-asserted in build-core-tests). The emitter reads `document.documentElement.dataset`.
     Both hashes are computed HERE, synchronously, by the same projection manifest-gate.js defines —
     computeHash needs the compute-closure predicate (`opts.isComputeAsset`, from manifest-gate.js) and
     is NOT restated: a second denylist would be the competing-vocabulary defect. No predicate → no stamp,
     in BOTH lanes, so the lanes cannot drift silently (build:check's byte-compare reds a one-sided stamp). */
  function computeHashFromInline(bundleText, isComputeAsset) {
    if (typeof isComputeAsset !== 'function') return null;
    var assets = plainInlineAssets(bundleText);
    var parts = [];
    for (var i = 0; i < assets.length; i++) {
      if (!isComputeAsset(assets[i].name)) continue;
      parts.push(assets[i].name + '\u0000' + sha256hex(assets[i].text));
    }
    parts.sort();
    return sha256hex(parts.join('\n')).slice(0, 12);
  }
  function projectCodeIdentity(html, manifestHash, computeHash) {
    if (typeof html !== 'string' || !/^[0-9a-f]{12}$/.test(String(manifestHash)) || !/^[0-9a-f]{12}$/.test(String(computeHash))) return html;
    var vault = [];
    var mask = function (m) {
      vault.push(m);
      return '\u0000DEXC' + (vault.length - 1) + '\u0000';
    };
    var masked = html.replace(INLINE_SCRIPT_RE, mask).replace(INLINE_STYLE_RE, mask);
    // Idempotent: strip a previous stamp from the <html> tag, then write the current one.
    masked = masked.replace(/(<html\b[^>]*?)\s+data-manifest-hash="[0-9a-f]{12}"\s+data-compute-hash="[0-9a-f]{12}"/i, '$1');
    masked = masked.replace(/<html\b[^>]*?(?=\s*\/?>)/i, function (tag) {
      return tag + ' data-manifest-hash="' + manifestHash + '" data-compute-hash="' + computeHash + '"';
    });
    return masked.replace(/\u0000DEXC(\d+)\u0000/g, function (_m, i) {
      return vault[+i];
    });
  }

  /* A bundle carries every script and stylesheet it needs, so a reference that stays in the output is a
     fault: the page asks the network for it, and each hash covers an empty body instead of the code. The
     builder accepts one spelling, a local path in double quotes, and stops on each other one. */
  function refuseUnread(tag, name) {
    throw new Error('build: ' + tag.open + ' is not inlined \u2014 write a local path as ' + name + '="\u2026"');
  }
  /* A tag that a browser and the hash reader read in two ways stops the build. A browser keeps the FIRST of
     two attributes with one name. The extractor above, and its copy in manifest-gate.js, end a script or
     style tag at its first `>`, so a `>` inside a value would put markup into the hashed body. A script
     inside an `<svg>` takes its file from `href` or `xlink:href`, and the readers here know `src` only. */
  function refuseAmbiguous(tag) {
    var seen = {};
    refuseOpenQuote(tag);
    tag.attrs.forEach(function (a) {
      if (Object.prototype.hasOwnProperty.call(seen, a.name)) throw new Error('build: ' + tag.open + ' has two "' + a.name + '" attributes');
      seen[a.name] = true;
      if (tag.kind === 'script' && (a.name === 'href' || a.name === 'xlink:href')) refuseUnread(tag, 'src');
      if (tag.kind !== 'link' && a.value && a.value.indexOf('>') >= 0) throw new Error('build: ' + tag.open + ' has a ">" inside a value \u2014 the hash reader ends the tag there');
    });
  }
  /* The builder writes `data-inline-src` as the FIRST attribute of a block, and the extractor above keeps the
     LAST one that it finds in the tag. So that text in the source, as a name or inside a value, puts another
     name on the hashed block. A style block of the source can carry its own name, and it goes out verbatim. */
  function refuseOwnName(tag) {
    tag.attrs.forEach(function (a) {
      var inName = a.name.indexOf('data-inline-src') >= 0 && !(tag.kind === 'style' && a.name === 'data-inline-src');
      var inValue = /data-inline-src/i.test(a.value || '');
      if (tag.kind !== 'link' && (inName || inValue)) throw new Error('build: ' + tag.open + ' carries the text "data-inline-src" \u2014 the hash reader takes the block name from it');
    });
  }
  /* The output, read by the EXTRACTOR and by the reader above. The two must take the same blocks, name by name
     and text by text. A script or style tag that the extractor does not take carries code that no hash
     covers. The extractor knows no comment and no string, so it can also take a block that no browser runs,
     and one name then has two texts. */
  function refuseUnhashed(html) {
    var hashed = plainInlineAssets(html),
      live = 0;
    eachTag(html, function (tag) {
      var own = attrOf(tag, 'data-inline-src');
      var covered = function (a) {
        return !!own && a.name === own.value && a.text === tag.body;
      };
      if (tag.kind === 'link' ? isStylesheet(tag) : !hashed.some(covered)) throw new Error('build: ' + tag.open + ' stays in the output, and no hash covers it');
      if (tag.kind !== 'link') live++;
    });
    if (hashed.length !== live)
      throw new Error('build: the hash reader takes ' + hashed.length + ' blocks and a browser reads ' + live + ' \u2014 a comment or a text holds a block with data-inline-src');
  }

  /* THE PAGE HOLDS ALL OF ITS CODE AND STYLE. A reference to a second file can also sit inside a block that the builder did
     inline, or in a link that it keeps: an `@import` or a `url()` in CSS, an `import()` in a script, a
     module script with its own body, a preload. This reads the OUTPUT, so it sees each block.
     A link stays only with a kind that loads no code and no style, or with no kind: a browser loads
     nothing for that one. An unknown kind stops the build.
     THE LIMITS. It reads the script, style and link tags only. An `<img>`, an `<iframe>`, an `<object>`,
     an `<embed>`, an SVG `<use>`, a `style="…"` attribute, a refresh in a `<meta>` and an icon can each
     name a second file, and none of them stops the build. The script test is a pattern and no parser. It finds `import(` and `import ("x")`, also in
     a comment or a string, and it leaves `import (x)` with a space alone, because a comment can say that.
     It does not read `new Worker`, `importScripts` or `fetch`. The CSS test does not read `image-set()`
     with a plain string, or an escaped `@import`. */
  var LINK_KINDS_KEPT = ['icon', 'shortcut', 'canonical', 'license', 'author', 'help'];
  var CSS_TOKEN_RE = /\/\*[\s\S]*?(?:\*\/|$)|url\(\s*(?:"([^"]*)"|'([^']*)'|([^\s"')]*))\s*\)|"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'|@import(?![\w-])/gi;
  function secondFileOfCss(text) {
    var m;
    CSS_TOKEN_RE.lastIndex = 0;
    for (m = CSS_TOKEN_RE.exec(text); m !== null; m = CSS_TOKEN_RE.exec(text)) {
      if (m[0].charAt(0) === '@') return text.slice(m.index, m.index + 60);
      if (!/^url/i.test(m[0])) continue; // a comment or a string
      var path = m[1] != null ? m[1] : m[2] != null ? m[2] : m[3];
      if (path && !/^(?:data:|#)/i.test(path)) return m[0].slice(0, 60);
    }
    return null;
  }
  function secondFileOfScript(tag) {
    if (isModule(tag) || attrOf(tag, 'src')) return tag.open;
    var m = /(?:^|[^.\w$])(import(?:\(|\s+\(\s*["'`])[^\n]{0,40})/.exec(tag.body);
    return m ? m[1] : null;
  }
  function secondFileOfLink(tag) {
    var rel = attrOf(tag, 'rel');
    var kinds = ((rel && rel.value) || '').toLowerCase().split(/\s+/).filter(Boolean);
    var kept = kinds.every(function (k) {
      return LINK_KINDS_KEPT.indexOf(k) >= 0;
    });
    return kept ? null : tag.open;
  }
  function refuseSecondFile(html) {
    eachTag(html, function (tag) {
      var found = tag.kind === 'link' ? secondFileOfLink(tag) : tag.kind === 'style' ? secondFileOfCss(tag.body) : secondFileOfScript(tag);
      if (!found) return;
      var name = attrOf(tag, 'data-inline-src');
      throw new Error('build: ' + (name ? '"' + name.value + '" has ' : '') + found + ' \u2014 the page then needs a second file');
    });
  }

  function build(opts) {
    opts = opts || {};
    var src = opts.srcHtml,
      assets = opts.assets || {};
    if (typeof src !== 'string') throw new Error('build: srcHtml must be a string');
    // ESM-MIGRATION Phase 1: resolve + wrap any `<script type="module">` refs into per-file classic
    // blocks (no-op when a src.html has none, so every existing bundle is byte-unchanged).
    var esm = esmBundle(src, assets);
    src = esm.srcHtml;
    assets = esm.assets;
    var out = '',
      i = 0,
      si = 0,
      ci = 0,
      assetNames = [];
    eachTag(src, function (tag) {
      var start = tag.start,
        body = tag.body,
        openTag = tag.open;
      refuseAmbiguous(tag);
      refuseOwnName(tag);
      out += src.slice(i, start); // verbatim up to the tag
      i = tag.close;

      if (tag.kind === 'link') {
        // an icon stays verbatim (`refuseSecondFile` stops a preload); a stylesheet is inlined, or it stops the build
        if (!isStylesheet(tag)) {
          out += openTag;
          return;
        }
        var href = plainRef(attrOf(tag, 'href'));
        if (!href) refuseUnread(tag, 'href');
        if (!(href in assets)) throw new Error('build: missing asset text for stylesheet "' + href + '"');
        assertSafe(href, assets[href]);
        out += '<style data-inline-src="' + href + '">' + assets[href] + '</style>';
        assetNames.push(href);
        return;
      }

      if (tag.kind === 'script') {
        var srcAttr = attrOf(tag, 'src');
        if (srcAttr) {
          var ref = plainRef(srcAttr);
          if (!ref) refuseUnread(tag, 'src'); // another spelling, or a source that is not local
          if (!(ref in assets)) throw new Error('build: missing asset text for script "' + ref + '"');
          assertSafeScript(ref, assets[ref]);
          var rest = openTag.slice(0, srcAttr.at) + openTag.slice(srcAttr.to);
          out += rest.replace(/^<script/i, '<script data-inline-src="' + ref + '"') + assets[ref] + '</script>';
          assetNames.push(ref);
        } else {
          var nm = 'inline:script:' + ci++;
          assertSafeScript(nm, body);
          out += openTag.replace(/^<script/i, '<script data-inline-src="' + nm + '"') + body + '</script>';
          assetNames.push(nm);
        }
      } else if (attrOf(tag, 'data-inline-src')) {
        out += src.slice(start, tag.close);
      } else {
        var snm = 'inline:style:' + si++;
        assertSafe(snm, body);
        out += openTag.replace(/^<style/i, '<style data-inline-src="' + snm + '"') + body + '</style>';
        assetNames.push(snm);
      }
    });
    out += src.slice(i);
    refuseUnhashed(out);
    refuseSecondFile(out);
    out = applyScriptHashes(out); // CSP strict script-src: fill __DEX_SCRIPT_HASHES__ (no-op if absent)
    out = projectVersion(out, opts.suiteVersion); // §📦 — outside every inline block, manifestHash-invariant
    var mh = manifestHashFromInline(out);
    var ch = computeHashFromInline(out, opts.isComputeAsset);
    if (ch) out = projectCodeIdentity(out, mh, ch); // roadmap §3 — same invariance, same construction
    return { html: out, manifestHash: mh, computeHash: ch, assetNames: assetNames };
  }

  root.DexBuild = {
    sha256hex: sha256hex,
    sha256base64: sha256base64,
    scriptSrcHashes: scriptSrcHashes,
    plainInlineAssets: plainInlineAssets,
    isPlainInline: isPlainInline,
    manifestHashFromInline: manifestHashFromInline,
    scanRefs: scanRefs,
    eachTag: eachTag,
    attrOf: attrOf,
    isStylesheet: isStylesheet,
    refuseUnread: refuseUnread,
    refuseAmbiguous: refuseAmbiguous,
    refuseSecondFile: refuseSecondFile,
    esmBundle: esmBundle,
    classicify: classicify,
    build: build,
    projectVersion: projectVersion,
    computeHashFromInline: computeHashFromInline,
    projectCodeIdentity: projectCodeIdentity,
    INLINE_SCRIPT_RE: INLINE_SCRIPT_RE,
    INLINE_STYLE_RE: INLINE_STYLE_RE
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.DexBuild;
})(typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : this);
