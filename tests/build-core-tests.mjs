/*
 * tests/build-core-tests.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 */
/* ════════════════════════════════════════════════════════════════════════
   tests/build-core-tests.mjs — gate the OWNED build (OWN-THE-BUILD Part A, A.4)
   ────────────────────────────────────────────────────────────────────────
   Pure-Node, zero deps. Four properties:
     1. SHA-256 KAT — the pure-JS sync sha256 in build-core.js IS SHA-256 (equals the
        published FIPS-180-4 vectors, hence equals crypto.subtle everywhere).
     2. DETERMINISM — building a bundle twice from identical source is byte-identical, and
        mutating one source byte MOVES the manifestHash.
     3. CROSS-RUNNER / CROSS-HASHER PARITY — the whole point of a shared core. For every OWNED
        (plain-inline) bundle: (a) build-core.js's SYNC manifestHash === manifest-gate.js's
        ASYNC (crypto.subtle) manifestHashFromText over the same bundle text — so the Node CLI,
        the browser driver, and the provenance gate can never disagree; (b) the freshly-built
        html === the committed .html (this IS `build.mjs --check`: committed bundle ≡ build(src)).
        Legacy __bundler/manifest bundles are SKIPPED (not yet migrated).
   Exit 0 = pass, 1 = failure, 2 = setup error. Wired into tests.yml alongside run-tests.mjs.
   ════════════════════════════════════════════════════════════════════════ */
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { webcrypto } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { committedUploadPath, corpusPath, makeRerecord, recipeInputPath, trackedUploadPath } from '../tools/regen-goldens-core.mjs';
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

if (!globalThis.crypto) globalThis.crypto = webcrypto; // manifest-gate.js async sha256 needs subtle

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const require = createRequire(import.meta.url);
const DexBuild = require(join(ROOT, 'tools', 'build-core.js'));
const ManifestGate = require(join(ROOT, 'manifest-gate.js'));
const SUITE_VERSION = JSON.parse(readFileSync(join(ROOT, 'suite.manifest.json'), 'utf8')).version; // §📦 — the owned-bundle legs must build the way build.mjs builds

const C = { reset: '\x1b[0m', red: '\x1b[31m', green: '\x1b[32m', dim: '\x1b[2m', bold: '\x1b[1m' };
const paint = (s, c) => (process.stdout.isTTY ? c + s + C.reset : s);
let fails = 0;
function ok(cond, name, detail) {
  if (cond) console.log(paint('  \u2713 ', C.green) + name + (detail ? paint('  ' + detail, C.dim) : ''));
  else {
    console.log(paint('  \u2715 ', C.red) + name + (detail ? paint('  ' + detail, C.dim) : ''));
    fails++;
  }
}
const readT = (p) => readFileSync(join(ROOT, p), 'utf8');
const srcFor = (b) => b.replace(/\.html$/, '.src.html');

function buildOne(bundleFile) {
  const srcHtml = readT(srcFor(bundleFile));
  const refs = DexBuild.scanRefs(srcHtml);
  const assets = {};
  for (const p of [...refs.styles, ...refs.scripts]) assets[p] = readT(p);
  // roadmap §3 — the same compute-closure predicate the node lane passes, so this rebuild carries the stamp
  return DexBuild.build({ srcHtml, assets, suiteVersion: SUITE_VERSION, isComputeAsset: ManifestGate.isComputeAsset });
}

async function main() {
  // 1) SHA-256 known-answer
  console.log(paint('\u25b8 SHA-256 known-answer (pure-JS \u2261 FIPS-180-4 \u2261 crypto.subtle)', C.bold));
  ok(DexBuild.sha256hex('') === 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', 'sha256("")');
  ok(DexBuild.sha256hex('abc') === 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad', 'sha256("abc")');
  ok(DexBuild.sha256hex('The quick brown fox jumps over the lazy dog') === 'd7a8fbb307d7809469ca9abcb0082e4f8d5651e46d3cdb762d02d0bf37c9e592', 'sha256(fox)');
  // non-ASCII (UTF-8 path): °₂ etc. must match crypto.subtle
  const uni = 'SpO\u2082 \u00b0C \u2192 \ud83d\udd2c';
  ok(DexBuild.sha256hex(uni) === (await ManifestGate.sha256hex(uni)), 'sha256(non-ASCII) \u2261 crypto.subtle');

  const BUNDLES = ManifestGate.MANIFEST_BUNDLES;
  const owned = BUNDLES.filter((b) => existsSync(join(ROOT, b)) && DexBuild.isPlainInline(readT(b)));
  console.log('\n' + paint('\u25b8 owned (plain-inline) bundles: ' + (owned.length ? owned.join(', ') : '(none yet)'), C.bold));

  /* ── §📦 projectVersion — the stamp is manifestHash-INVARIANT by construction ─────────────────
     The whole license to stamp versions per release is this invariance; if it ever breaks, releases
     start moving every fixture and the deferral's original objection comes back. So it is gated with
     a DECOY: a version-shaped string inside an inline script block must be unreachable. */
  {
    const q = String.fromCharCode(34);
    const synth = [
      '<title>SynthDex \u00b7 v1.0</title>',
      '<div class=' + q + 'logo-sub' + q + '>v1.0 \u00b7 Tepna</div>',
      '<script data-inline-src=' + q + 'a.js' + q + '>var deco = ' + q + 'class=\\' + q + 'version-badge\\' + q + '>v9.9' + q + ';</scr' + 'ipt>',
      '<span class=' + q + 'version-badge' + q + '>v1.0</span>'
    ].join('\n');
    const stamped = DexBuild.projectVersion(synth, '3.1.4');
    ok(stamped.includes('<title>SynthDex \u00b7 v3.1.4</title>'), 'projectVersion stamps the title anchor');
    ok(stamped.includes('logo-sub' + q + '>v3.1.4'), 'projectVersion stamps .logo-sub');
    ok(stamped.includes('version-badge' + q + '>v3.1.4</span>'), 'projectVersion stamps .version-badge');
    ok(stamped.includes('v9.9'), 'DECOY inside an inline script is untouched \u2014 inline blocks are masked, not trusted');
    ok(DexBuild.projectVersion(synth) === synth, 'no version \u2192 byte-identical no-op');
    ok(DexBuild.projectVersion(synth, 'v; alert(1)') === synth, 'non-semver version \u2192 no-op (never interpolated)');
    ok(DexBuild.projectVersion(stamped, '3.1.4') === stamped, 'idempotent');
    /* ── THE SHIPPED FLEET, not just the pure function ────────────────────────────────────────
       Every leg above tests `projectVersion` against a synthetic string, and all of them passed
       while `Integrator.html` — a full GATE-A bundle — shipped v2.8.0 with NO version anywhere.
       Its `.logo-sub` existed but carried no semver, and the projection replaces an EXISTING one,
       so the regex matched nothing, the bundle was left byte-identical, `build.mjs --check`'s
       byte-compare stayed green, and no gate could see it. A stamp that matched nothing is
       indistinguishable from a stamp that was not needed — which is the examined-nothing shape.

       So this asserts PRESENCE on the artifacts themselves: a check that the version IS there is
       the only kind that can see it missing.

       ⚠️ THE ANCHOR IS `<title>`, DELIBERATELY. It is the only one all nine carry — CPAPDex and
       MotionDex have no `.logo-sub` and no `.version-badge` at all, so asserting either would red
       two healthy bundles and teach the next reader to ignore this test. Measured, not assumed:
       title 9/9, logo-sub 7/9, version-badge 6/9. */
    for (const b of ManifestGate.MANIFEST_BUNDLES) {
      const f = join(ROOT, b);
      if (!existsSync(f)) {
        ok(false, 'GATE-A bundle ' + b + ' is present to check its version');
        continue;
      }
      const title = (readFileSync(f, 'utf8').match(/<title>[^<]*<\/title>/) || [''])[0];
      ok(title.includes('v' + SUITE_VERSION), b + ' <title> carries the CURRENT suite version (v' + SUITE_VERSION + ')');
    }

    const noAnchors = '<title>Orchestrator</title><p>no version UI</p>';
    ok(DexBuild.projectVersion(noAnchors, '3.1.4') === noAnchors, 'bundle without anchors \u2192 byte-identical (orchestrators)');
    // THE invariance leg: same source built with and without the stamp \u2192 SAME manifestHash, different html
    // (no tag-filter regex here — CodeQL js/bad-tag-filter fires on any such pattern, and a fixture
    //  needs no parsing: build the source string directly, once, and hand it to both builds)
    const src2 = '<html><head><title>S \u00b7 v1.0</title></head><body><script src=' + q + 'x.js' + q + '></scr' + 'ipt></body></html>';
    const plain = DexBuild.build({ srcHtml: src2, assets: { 'x.js': 'var x=1;' } });
    const withV = DexBuild.build({ srcHtml: src2, assets: { 'x.js': 'var x=1;' }, suiteVersion: '3.1.4' });
    ok(plain.manifestHash === withV.manifestHash, 'manifestHash INVARIANT under the version stamp', plain.manifestHash);
    ok(plain.html !== withV.html && withV.html.includes('v3.1.4'), 'html differs only by the stamp');
  }

  /* A reference the reader does not inline must STOP the build. It used to pass: the output kept a network
     edge, the block text was empty, and each hash covered that empty body. */
  {
    const shell = (tag, head) => '<html><head>' + (head || '') + '</head><body>' + (tag ? tag + '</scr' + 'ipt>' : '') + '</body></html>';
    const assets = { 'x.js': 'var x=1;', 's.css': 'p{color:red}' };
    const run = (srcHtml, more) => {
      try {
        return { html: DexBuild.build({ srcHtml, assets: { ...assets, ...more } }).html, err: '' };
      } catch (e) {
        return { html: '', err: String(e.message) };
      }
    };
    for (const tag of [
      "<script src='x.js'>",
      '<script src=x.js>',
      '<script defer\nsrc=x.js>',
      '<script src>',
      '<script id="a"src=x.js>',
      '<script type="module" src=\'x.js\'>',
      '<script src="">',
      '<script src="https://example.org/x.js">',
      // the script of an <svg>
      '<script href="x.js">',
      '<script xlink:href="https://example.org/x.js">',
      '<script XLINK:HREF="x.js" src="x.js">'
    ]) {
      const r = run(shell(tag));
      ok(r.err.includes('is not inlined') && r.err.includes(tag), 'a script reference that is not inlined stops the build: ' + JSON.stringify(tag), r.err || 'built');
    }
    for (const link of [
      "<link rel='stylesheet' href='s.css'>",
      '<link rel=stylesheet href=s.css>',
      '<link rel="stylesheet" href=s.css>',
      '<link rel="stylesheet">',
      '<link rel="stylesheet" href="https://example.org/s.css">'
    ]) {
      const r = run(shell('', link));
      ok(r.err.includes('is not inlined') && r.err.includes(link), 'a stylesheet that is not inlined stops the build: ' + JSON.stringify(link), r.err || 'built');
    }
    // CONTROLS — the accepted form, and text that only looks like a reference
    const good = run(shell('<script defer src="x.js">', '<link rel="stylesheet" href="s.css">'));
    ok(good.html.includes('var x=1;') && good.html.includes('p{color:red}'), 'the double-quoted form is inlined', good.err);
    /* The text after each of these is live in a browser, so a script there is a script of the page. */
    for (const comment of ['<!-- a -->', '<!---->', '<!-->', '<!--->', '<!-- a --!>']) {
      const live = run(shell(comment + '<script src="x.js">'));
      ok(live.html.includes('>var x=1;</scr' + 'ipt>'), 'a script after the comment ' + JSON.stringify(comment) + ' is inlined', live.err || live.html);
      const far = run(shell(comment + '<script src="https://a.invalid/x.js">') + '<!-- b -->');
      ok(far.err !== '', 'a remote script after the comment ' + JSON.stringify(comment) + ' stops the build', far.html);
    }
    /* THE END OF A BLOCK, as a browser reads it. After `<!--` and `<script` in a body the browser steps over one
       end tag, and a comment with no end hides each tag after it. The builder hashed or inlined other text. */
    const END = '</scr' + 'ipt>';
    for (const body of ['<!--<script>a()', '<!-- b --><!--\n<SCRIPT/', '<!-->-- <!-- <script ']) {
      const own = run(shell('<script>' + body));
      ok(own.err.includes('holds "<!--" and then "<script"'), 'an inline body that a browser does not end stops the build: ' + JSON.stringify(body), own.err || own.html);
      const file = run(shell('<script src="x.js">'), { 'x.js': 'var t=`' + body + '`;' });
      ok(file.err.includes('"x.js" holds'), 'a file that a browser does not end stops the build: ' + JSON.stringify(body), file.err || file.html);
    }
    for (const body of ['<!-- b --><script>', '<!--><script>', '<!---><script>', '<script><!--', '<!--<scripted>', '<! --<script>']) {
      const r = run(shell('<script>' + body));
      ok(r.html.includes('>' + body + END), 'a body that ends at its end tag goes out verbatim: ' + JSON.stringify(body), r.err || r.html);
    }
    const open = run(shell('', '<!-- a ') + '<script src="x.js">' + END);
    ok(open.err.includes('does not close'), 'a comment with no end stops the build', open.html);
    for (const el of ['<script-x></script-x>', '<style-x></style-x>']) {
      const r = run(shell(el + '<script src="x.js">'));
      ok(r.html.includes(el + '<script data-inline-src="x.js">var x=1;' + END), 'a custom element is no script and no style: ' + JSON.stringify(el), r.err || r.html);
    }
    /* THE EXTRACTOR AGAINST THE BROWSER. The hash reader is a pattern: it knows no comment and no string. A
       block that only the hash reader sees put a second text under one name, and the page hash moved. */
    const named = (n, body) => '<script data-inline-src="' + n + '">' + body + END;
    for (const [src, says, assets] of [
      [shell('<script src="x.js">', '<!-- ' + named('x.js', 'var x=2;') + ' -->'), 'takes 2 blocks and a browser reads 1'],
      [shell('<script src="x.js">', '<!-- ' + named('x.js', 'var x=1;') + ' -->'), 'takes 2 blocks and a browser reads 1'],
      [shell('<script src="x.js">', '<!-- <style data-inline-src="s.css">p{}</style> -->'), 'takes 2 blocks and a browser reads 1'],
      [shell('<script src="x.js">', '<!-- <script data-inline-src="x.js"> -->'), 'no hash covers it'],
      [shell('<script src="x.js">') + '<link rel="stylesheet" href="s.css">', 'no hash covers it', { 'x.js': 'var t=\'<style data-inline-src="q">\';', 's.css': 'p{color:red}' }]
    ]) {
      const r = run(src, assets);
      ok(r.err.includes(says), 'a block that only the hash reader sees stops the build: ' + JSON.stringify(src), r.err || 'built');
    }
    const plain = run(shell('<script src="x.js">', '<!-- <script>var x=2;' + END + ' -->'));
    ok(plain.html.includes('>var x=1;' + END), 'CONTROL · a comment that holds a script with no block name builds', plain.err);
    /* A VALUE OF ANOTHER TAG is no markup, and the text of a title or a textarea has two readings. */
    for (const el of ['<meta name="d" content="a <!-- b">', "<p title='<script src=y.js>'></p>", '<i x="-->"></i>', '<title>a < b</title>', '<TEXTAREA>a</TEXTAREA >']) {
      const r = run(shell(el + '<script src="x.js">'));
      ok(r.html.includes(el + '<script data-inline-src="x.js">var x=1;' + END), 'a value or a text of another tag is not read as a tag: ' + JSON.stringify(el), r.err || r.html);
    }
    for (const el of ['<title>a <!-- b</title>', '<textarea><script src="x.js">' + END + '</textarea>', '<svg><title><link rel="stylesheet" href="s.css"></title></svg>']) {
      const r = run(shell('<script src="x.js">', el));
      ok(r.err.includes('holds markup'), 'markup in the text of a title or a textarea stops the build: ' + JSON.stringify(el), r.err || 'built');
    }
    const quote = run(shell('<p title="a><script src="x.js">'));
    ok(quote.err.includes('<p title="a><script src="x.js">') || quote.err.includes('a quote that does not close'), 'a quote with no end in another tag stops the build', quote.html);
    const css = run(shell('<script src="x.js">', '<link rel="stylesheet" href="s.css">'), { 'x.js': 'var x=1;', 's.css': 'p::before{content:"<!--<script "}' });
    ok(css.html.includes('content:"<!--<script "}</style>'), 'a style body has no script state, so that text in it builds', css.err);
    /* `<!--` is text inside an attribute value, so the tag after it is live and is read as such. */
    const wraps = [
      ['<div title="<!--">x</div>', '<i title="-->">y</i>'],
      ["<div title='<!--'>x</div>", '<!-- b -->'],
      ['</div title="<!--">', '<!-- b -->'],
      ['<!doctype html "<!--">', '<!-- b -->'],
      ['<?a <!-- >', '<!-- b -->']
    ];
    for (const [before, after] of wraps) {
      const at = JSON.stringify(before);
      ok(run(shell(before + '<script src="x.js"></scr' + 'ipt>' + after)).html.includes('>var x=1;</scr' + 'ipt>'), 'a script after ' + at + ' is inlined');
      ok(run(shell(before + '<script>var z=1;</scr' + 'ipt>' + after)).html.includes('data-inline-src="inline:script:0"'), 'an inline script after ' + at + ' gets a name');
      ok(run(shell(before + '<script src="https://a.invalid/x.js"></scr' + 'ipt>' + after)).err !== '', 'a remote script after ' + at + ' stops the build');
      ok(run(shell(before + '<link rel="stylesheet" href="https://a.invalid/x.css">' + after)).err !== '', 'a remote style after ' + at + ' stops the build');
    }
    /* The content of these elements is text, or markup in an SVG title: a comment start there stops the build. */
    for (const el of ['title', 'TITLE', 'textarea', 'noscript', 'iframe', 'xmp', 'noembed', 'noframes', 'plaintext']) {
      const r = run(shell('<' + el + '><!--</' + el + '><script src="x.js"></scr' + 'ipt><p>--></p>'));
      ok(/holds markup|does not close there/.test(r.err), 'a comment start inside <' + el + '> stops the build', r.err || r.html);
      const plain = run(shell('<' + el + '>a</' + el + '><!-- b --><script src="x.js"></scr' + 'ipt>'));
      ok(plain.html.includes('>var x=1;</scr' + 'ipt>'), 'a comment after </' + el + '> is a comment', plain.err);
    }
    /* The text of these elements ends at the FIRST end tag, so a comment or a quote that runs over it hides a live script. */
    const live = '<script>live()' + END;
    for (const el of ['noscript', 'iframe', 'xmp', 'noembed', 'noframes', 'title', 'textarea']) {
      for (const [open, shut] of [
        ['<!-- x ', ' -->'],
        ["<b a='", "'>"],
        ['</b a="', '">'],
        ['<b a=', '>']
      ]) {
        const r = run(shell('<' + el + '>' + open + '</' + el + '>' + live + shut));
        if (open === '<b a=') ok(r.err !== '' || r.html.includes('data-inline-src="inline:script:0">live()'), 'a value with no quote hides no script after </' + el + '>', r.html);
        else ok(/holds markup|does not close there/.test(r.err), 'text that runs over </' + el + '> stops the build: ' + JSON.stringify(open), r.err || r.html);
      }
      const whole = run(shell('<' + el + '><b a="x">y</b></' + el + '>' + live));
      ok(whole.html.includes('data-inline-src="inline:script:0">live()'), 'CONTROL · a script after a whole <' + el + '> text gets a name', whole.err);
    }
    const kept = run(shell('<noscript><!-- a --><p>Scripts are off.</p></noscript>' + live));
    ok(kept.html.includes('<noscript><!-- a --><p>') && kept.html.includes('inline:script:0'), 'CONTROL · a comment that closes inside <noscript> builds', kept.err);
    ok(run(shell('<svg><title><script src="https://a.invalid/x.js"></scr' + 'ipt></title></svg>')).err !== '', 'a remote script inside an SVG title stops the build');
    ok(/section/.test(run(shell('<svg><![CDATA[ > <!-- ]]></svg><script src="x.js"></scr' + 'ipt><p>--></p>')).err), 'a CDATA section stops the build');
    for (const link of ['<link href="x.png">', '<link rel="" href="x.png">']) ok(run(shell(link)).html.includes(link), link + ' has no kind and stays as it is');
    /* ONE READER of the open tag. Each form below went through a pattern on the raw tag: the reference stayed
       in the output, the wrong file went in, or a legal page stopped the build. */
    const SRC = 'data-inline-src="x.js"';
    for (const tag of ['<script src = "x.js">', '<script SRC="x.js">', '<script data-note=\' src="y.js"\' src="x.js">']) {
      const r = run(shell(tag));
      ok(r.html.includes(SRC) && r.html.includes('>var x=1;</scr' + 'ipt>'), 'a local path in double quotes is inlined: ' + JSON.stringify(tag), r.err || r.html);
    }
    for (const link of [
      '<link rel = "stylesheet" href="s.css">',
      '<link rel=\'stylesheet\' href="s.css">',
      '<link title="a>b" rel="stylesheet" href="s.css">',
      '<link rel="preload stylesheet" href="s.css">'
    ]) {
      const r = run(shell('', link));
      ok(r.html.includes('<style data-inline-src="s.css">p{color:red}</style>') && !r.html.includes('<link'), 'a stylesheet link is inlined: ' + JSON.stringify(link), r.err || r.html);
    }
    for (const [tag, says] of [
      ['<script data-x="a>b" src="x.js">', '">" inside a value'],
      ['<script src="x.js" data-x="a>b">', '">" inside a value'],
      ['<script data-x="a>b">', '">" inside a value'],
      ['<script src=\'x.js\' src="old.js">', 'two "src" attributes'],
      ['<script data-x="a src="x.js">', 'a quote that does not close'],
      ['<script src="x.js" data-inline-src="y.js">', 'the text "data-inline-src"'],
      ['<script data-inline-src="y.js">', 'the text "data-inline-src"'],
      ['<script src="x.js" x-data-inline-src="y.js">', 'the text "data-inline-src"'],
      ['<script src="x.js" data-note=\' DATA-INLINE-SRC="y.js"\'>', 'the text "data-inline-src"']
    ]) {
      const r = run(shell(tag));
      ok(r.err.includes(says) && r.err.includes(tag), 'a tag with two readings stops the build: ' + JSON.stringify(tag), r.err || 'built');
    }
    {
      const r = run("<style data-inline-src='k'>p{}</style>");
      ok(r.err.includes('no hash covers it'), 'a style block that the hash reader does not see stops the build', r.err || 'built');
      const note = run('<style data-note=\' data-inline-src="k"\'>p{}</style>');
      ok(note.err.includes('the text "data-inline-src"'), 'a style tag with that text inside a value stops the build', note.err || 'built');
      const own = '<style data-inline-src="k">p{}</style>';
      ok(run(own).html.includes(own), 'CONTROL · a style block with its own name goes out verbatim', run(own).err);
      const body = 'var x=1;\nvar t="<script src=\'y.js\'>";';
      const str = run(shell('<script>' + body));
      ok(str.html.includes(body), 'CONTROL · a tag inside a string of app code is not read as a tag', str.err);
      const refs = DexBuild.scanRefs(shell('<script data-note=\' src="y.js"\' src = "x.js">', '<link title="a>b" rel=stylesheet href="s.css"><style-guide></style-guide>'));
      ok(refs.scripts.join() === 'x.js' && refs.styles.join() === 's.css', 'scanRefs names the files that the build inlines', JSON.stringify(refs));
      for (const tag of ['<script type=\'module\' src="x.js">', '<script type=module src="x.js">', '<script src="x.js" type="module">', '<script src="x.js" type=" MODULE ">']) {
        const m = run(shell(tag));
        ok(m.html.includes(SRC + '>(function(){') && !m.html.includes('type='), 'a module is wrapped in each spelling of its type: ' + JSON.stringify(tag), m.err || m.html);
      }
    }
    for (const tag of ['<script data-src="x.js">', '<script data-note=" src=x.js">', "<script data-note=' src=x.js'>", '<script data-note=\' src="x.js"\'>']) {
      const r = run(shell(tag));
      ok(r.html.includes('data-inline-src="inline:script:0"'), 'an inline block is not a reference: ' + JSON.stringify(tag), r.err);
    }
    for (const link of [
      '<link rel="icon" href="stylesheet.png">',
      '<link rel=icon href=stylesheet.png>',
      '<link data-rel="stylesheet" rel="icon" href="a.png">',
      '<link rel="icon" href="a.png" title="see rel=stylesheet">',
      '<link-card></link-card>',
      "<!-- <script src='old.js'></script> <link rel=stylesheet href=o.css> -->",
      '<style-guide></style-guide>'
    ]) {
      const r = run(shell('', link));
      ok(r.html.includes(link), 'a link of another kind stays verbatim: ' + JSON.stringify(link), r.err);
    }
    /* A REFERENCE TO A SECOND FILE inside a block or in a link that stays. Each of these built, and the page
       then asked for a file that the bundle does not hold. */
    const one = 'needs a second file';
    for (const link of [
      '<link rel="preload" href="x.js" as="script">',
      '<link rel="modulepreload" href="x.js">',
      '<link rel="PREFETCH" href="x.js">',
      '<link rel="icon preload" href="x.js">',
      '<link rel="preconnect" href="https://a.invalid">'
    ]) {
      const r = run(shell('', link));
      ok(r.err.includes(one) && r.err.includes(link), 'a link that loads a file stops the build: ' + JSON.stringify(link), r.err || 'built');
    }
    for (const css of [
      '@import "y.css";',
      '@import url(y.css);',
      "@IMPORT'y.css';",
      '/* a */@import "y.css";',
      'p{color:red}@import url("https://a.invalid/y.css");',
      'p{background:url(y.png)}',
      'p{background:url( "y.png" )}',
      "p{background:URL('../y.png')}",
      '@font-face{src:url(//a.invalid/y.woff2)}',
      '@font-face{src:url(https://a.invalid/y.woff2)}',
      'p{background:url(databank.png)}',
      'p{content:"it\\"s"}q{background:url(y.png)}'
    ]) {
      const r = run(shell('', '<style>' + css + '</style>'));
      ok(r.err.includes(one) && r.err.includes('"inline:style:0"'), 'a style that loads a file stops the build: ' + JSON.stringify(css), r.err || 'built');
    }
    for (const css of [
      '/* no CDN @import. url(y.png) */p{color:red}',
      'p::after{content:"@import url(y.png)"}',
      "p::after{content:'a\\'@import'}",
      'p{background:url("data:image/svg+xml,%3Csvg%3E")}',
      'p{background:url(data:image/png;base64,AA==)}',
      'p{fill:url(#grad)}',
      '@import-note{}',
      'p{background:url()}'
    ]) {
      const r = run(shell('', '<style>' + css + '</style>'));
      ok(r.html.includes(css), 'a style that loads no file is built: ' + JSON.stringify(css), r.err);
    }
    for (const js of ['import("./y.js");', "x=1;import('./y.js')", 'const y = await import (`./y.js`);', 'p.then(()=>import(name))']) {
      const r = run(shell('<script>' + js));
      ok(r.err.includes(one) && r.err.includes('"inline:script:0"'), 'a script that imports a file stops the build: ' + JSON.stringify(js), r.err || 'built');
    }
    for (const js of ['/* the next import (A3) */var a=1;', 'db.import("x");', 'reimport("x");', '$import("x");', 'var imported=1;']) {
      const r = run(shell('<script>' + js));
      ok(r.html.includes(js), 'a script that imports no file is built: ' + JSON.stringify(js), r.err);
    }
    for (const type of ['type="module"', 'type=module', 'type=" MODULE "']) {
      const r = run(shell('<script ' + type + '>import "./y.js";'));
      ok(r.err.includes(one) && r.err.includes(type), 'a module script with its own body stops the build: ' + type, r.err || 'built');
    }
    {
      let named = '';
      try {
        DexBuild.build({ srcHtml: shell('<script src="x.js">', '<link rel="stylesheet" href="s.css">'), assets: { 'x.js': 'var x=1;', 's.css': '@import "y.css";' } });
      } catch (e) {
        named = String(e.message);
      }
      ok(named.includes('"s.css" has @import "y.css"'), 'the refusal names the file and the reference', named || 'built');
    }
    for (const link of [
      '<link rel="canonical" href="https://a.invalid/x">',
      '<link rel="shortcut icon" href="data:,">',
      '<link rel="Shortcut  ICON" href="data:,">',
      '<link rel=" icon " href="data:,">'
    ]) {
      const r = run(shell('', link));
      ok(r.html.includes(link), 'a link that loads no code and no style stays: ' + JSON.stringify(link), r.err);
    }
  }
  /* ── roadmap §3 projectCodeIdentity — the version stamp's sibling, same invariance, same decoy ──
     The emitter reads `data-manifest-hash` / `data-compute-hash` off <html>; the stamp must therefore be
     (a) present on every shipped GATE-A bundle, (b) EQUAL to what manifest-gate.js computes from the
     artifact (cross-hasher parity — build-core hashes synchronously, the gate asynchronously), and (c)
     manifestHash-INVARIANT, or every render edit would move every fixture through the stamp itself. */
  {
    const q = String.fromCharCode(34);
    const A = { 'x.js': 'var x=1;', 'y-render.js': 'var y=1;' };
    const src3 =
      '<html lang=' +
      q +
      'en' +
      q +
      '><head><title>S \u00b7 v1.0</title></head><body><script src=' +
      q +
      'x.js' +
      q +
      '></scr' +
      'ipt><script src=' +
      q +
      'y-render.js' +
      q +
      '></scr' +
      'ipt></body></html>';
    const plain = DexBuild.build({ srcHtml: src3, assets: A });
    const stamped = DexBuild.build({ srcHtml: src3, assets: A, isComputeAsset: ManifestGate.isComputeAsset });
    ok(plain.computeHash === null && !plain.html.includes('data-compute-hash'), 'no predicate \u2192 no stamp, computeHash null (lanes cannot drift one-sided)');
    ok(plain.manifestHash === stamped.manifestHash, 'manifestHash INVARIANT under the code-identity stamp', stamped.manifestHash);
    ok(/^<html lang="en" data-manifest-hash="[0-9a-f]{12}" data-compute-hash="[0-9a-f]{12}">/.test(stamped.html), 'stamp lands on the <html> tag, outside every inline block');
    ok((stamped.html.match(/data-manifest-hash/g) || []).length === 1, 'exactly ONE stamp');
    ok(
      stamped.html.includes('data-manifest-hash="' + stamped.manifestHash + '"') && stamped.html.includes('data-compute-hash="' + stamped.computeHash + '"'),
      'the stamped values are the returned hashes'
    );
    ok(DexBuild.projectCodeIdentity(stamped.html, stamped.manifestHash, stamped.computeHash) === stamped.html, 'idempotent');
    const renderEdit = DexBuild.build({ srcHtml: src3, assets: { 'x.js': 'var x=1;', 'y-render.js': 'var y=2;' }, isComputeAsset: ManifestGate.isComputeAsset });
    ok(
      renderEdit.computeHash === stamped.computeHash && renderEdit.manifestHash !== stamped.manifestHash,
      'a render-only edit moves manifestHash, NOT computeHash (the projection is manifest-gate\u2019s, not a restatement)'
    );
    const dspEdit = DexBuild.build({ srcHtml: src3, assets: { 'x.js': 'var x=2;', 'y-render.js': 'var y=1;' }, isComputeAsset: ManifestGate.isComputeAsset });
    ok(dspEdit.computeHash !== stamped.computeHash, 'a compute-closure edit moves computeHash');
    // DECOY: a stamp-shaped string INSIDE an inline script is unreachable (masked, not trusted)
    const decoySrc = '<html><head></head><body><script src=' + q + 'd.js' + q + '></scr' + 'ipt></body></html>';
    const decoy = DexBuild.build({
      srcHtml: decoySrc,
      assets: { 'd.js': 'var s=' + q + '<html data-manifest-hash=\\' + q + '000000000000\\' + q + ' data-compute-hash=\\' + q + '000000000000\\' + q + '>' + q + ';' },
      isComputeAsset: ManifestGate.isComputeAsset
    });
    ok(
      decoy.html.includes('000000000000') && (decoy.html.match(/data-manifest-hash/g) || []).length === 2 && /^<html data-manifest-hash="[0-9a-f]{12}"/.test(decoy.html),
      'DECOY inside an inline script is untouched; the real <html> tag is stamped'
    );
    // cross-hasher parity + presence on the SHIPPED fleet (an absent stamp reads as an undefined dataset — examined-nothing)
    const parity = await (async () => {
      const out = [];
      out.push([(await ManifestGate.computeHashFromText(stamped.html)) === stamped.computeHash, 'synthetic: build-core computeHash === manifest-gate computeHashFromText']);
      for (const b of ManifestGate.MANIFEST_BUNDLES) {
        const f = join(ROOT, b);
        if (!existsSync(f)) {
          out.push([false, 'GATE-A bundle ' + b + ' present to check its code-identity stamp']);
          continue;
        }
        const text = readFileSync(f, 'utf8');
        const m = text.match(/^<html[^>]*data-manifest-hash="([0-9a-f]{12})" data-compute-hash="([0-9a-f]{12})"/m);
        const mh = await ManifestGate.manifestHashFromText(text);
        const ch = await ManifestGate.computeHashFromText(text);
        out.push([!!m && m[1] === mh && m[2] === ch, b + ' <html> carries its OWN manifestHash + computeHash (' + (m ? m[1] + '/' + m[2] : 'NO STAMP') + ' vs ' + mh + '/' + ch + ')']);
      }
      return out;
    })();
    for (const [pass, label] of parity) ok(pass, label);
  }
  for (const b of owned) {
    console.log(paint('  \u2500 ' + b, C.dim));
    const r1 = buildOne(b),
      r2 = buildOne(b);
    ok(r1.html === r2.html && r1.manifestHash === r2.manifestHash, b + ' deterministic (build \u00d72 byte-identical)', r1.manifestHash);
    // mutate one executed-code byte -> manifestHash must move (fingerprint sensitivity)
    const s = readT(srcFor(b));
    const rf = DexBuild.scanRefs(s);
    const a = {};
    for (const p of [...rf.styles, ...rf.scripts]) a[p] = readT(p);
    const firstScript = rf.scripts[0];
    a[firstScript] = a[firstScript] + '\n;/*drift*/';
    const rMut = DexBuild.build({ srcHtml: s, assets: a, suiteVersion: SUITE_VERSION, isComputeAsset: ManifestGate.isComputeAsset });
    ok(rMut.manifestHash !== r1.manifestHash, b + ' manifestHash moves on an executed-code change');
    // CROSS-HASHER PARITY: sync core === async manifest-gate (crypto.subtle)
    const gateHash = await ManifestGate.manifestHashFromText(r1.html);
    ok(gateHash === r1.manifestHash, b + ' build-core sync hash \u2261 manifest-gate async hash', gateHash + ' \u2261 ' + r1.manifestHash);
    // --check: committed bundle === fresh build(source)
    ok(r1.html === readT(b), b + ' committed \u2261 fresh build(' + srcFor(b) + ')');
  }
  if (!owned.length) console.log(paint('  \u2218 no owned bundles yet \u2014 core KAT + determinism still gate; parity legs activate as bundles migrate', C.dim));

  /* ════ THE SECOND ARTIFACT A RE-STAMP DOES NOT WRITE ═══════════════════════════════════════════
     (row 2026-09-23-build-restamp-line-counts-not-names) `restampLedgers` writes the fixture records
     in `provenance/<App>.json` and NOTHING else. Three of the nine nodes ALSO embed
     `code.manifestHash` inside the exported golden, and only re-running the app can move that copy.
     The build line used to say "N fixture(s) re-stamped"; a session read that as completion and
     pushed goldens still carrying the previous code identity. These legs pin the split as a KNOWN
     ANSWER over committed bytes, so the day a node starts or stops embedding the stamp, the
     message's premise reds here instead of misleading someone. */
  /* THE SPLIT IS PER SHAPE, NOT PER NODE (2026-11-25). The stamp lives in `measurement[*].code`,
     which only the `measurement` export shape has. ECGDex now commits a SECOND shape - the summary
     export, whose payload is named sections (hrv, apnea, sleep, ...) and carries no `measurement`
     array at all. So a per-NODE all-or-nothing count reds on a golden that could not carry the stamp
     under any build, which says nothing about a stale code identity. The legs below key on the shape
     each golden actually has, and the split stays all-or-nothing INSIDE a shape. A node that silently
     stops stamping its `measurement` goldens still reds here. */
  /* ════ THE TWO CORPUS RESOLVERS ARE DIFFERENT RULES, AND EACH OWES ITS OWN CONTROL ═══════════
     Four `npm run check` steps used to red in a checkout whose `uploads/` is absent, having read no
     corpus byte (measured 2026-11-29 by Osprey, reproduced 2026-11-30: exits 2, 1, 1, 1). The fix
     gives them two resolvers that must NOT behave alike, so a reading of the source cannot say
     which is which — these legs run them over a planted tree and a DECOY override instead.

     `corpusPath` is EXCLUSIVE: an override REPLACES every live root. Its leg bites on every machine.
     `committedUploadPath` is LOCAL-FIRST: a committed artifact this checkout holds is never judged
     by another tree's copy (`tests/run-tests.mjs` :1488, :1610). Reverse either one and a leg below
     reds — the asymmetry is the whole point, and a hand-read of the two bodies looks identical.
     The fourth leg is the §∅ one: no tree holds the file, so the answer is null and never a path. */
  {
    const tmp = mkdtempSync(join(tmpdir(), 'dex-corpus-resolve-'));
    const saved = process.env.DEX_UPLOADS;
    try {
      mkdirSync(join(tmp, 'tree', 'uploads', 'sub'), { recursive: true });
      mkdirSync(join(tmp, 'decoy', 'sub'), { recursive: true });
      writeFileSync(join(tmp, 'tree', 'uploads', 'sub', 'f.json'), 'LOCAL');
      writeFileSync(join(tmp, 'decoy', 'sub', 'f.json'), 'DECOY');
      process.env.DEX_UPLOADS = join(tmp, 'decoy');
      const local = committedUploadPath(join(tmp, 'tree'), join('uploads', 'sub', 'f.json'));
      ok(local !== null && readFileSync(local, 'utf8') === 'LOCAL', "committedUploadPath: this checkout's own copy WINS over the override", String(local));
      const away = committedUploadPath(join(tmp, 'no-such-tree'), join('uploads', 'sub', 'f.json'));
      ok(away !== null && readFileSync(away, 'utf8') === 'DECOY', 'committedUploadPath: a file this checkout does NOT hold is found where the corpus is', String(away));
      ok(committedUploadPath(join(tmp, 'no-such-tree'), join('uploads', 'sub', 'gone.json')) === null, 'committedUploadPath: a file NO tree holds is null \u2014 never an invented path (\u2205)');
      ok(
        corpusPath(join(tmp, 'tree'), join('uploads', 'sub', 'f.json')) === join(tmp, 'decoy', 'sub', 'f.json'),
        'corpusPath: the override REPLACES a live local root, so an empty one is still a sound absence control'
      );
      ok(corpusPath(join(tmp, 'tree'), join('tools', 'x.mjs')) === join(tmp, 'tree', 'tools', 'x.mjs'), 'corpusPath: a path outside uploads/ is returned untouched');
      /* `trackedUploadPath` is the resolver of the folds. It takes the local copy as its sibling does,
         and it never returns null: with no copy at all it names the place where the search looked. */
      ok(trackedUploadPath(join(tmp, 'tree'), 'uploads/sub') === join(tmp, 'tree', 'uploads/sub'), 'trackedUploadPath: the folder of this checkout WINS over the override');
      ok(trackedUploadPath(join(tmp, 'no-such-tree'), 'uploads/sub') === join(tmp, 'decoy', 'sub'), 'trackedUploadPath: a folder this checkout does NOT hold is found where the corpus is');
      ok(
        trackedUploadPath(join(tmp, 'no-such-tree'), 'uploads/gone') === join(tmp, 'decoy', 'gone'),
        'trackedUploadPath: a folder NO tree holds is named in the corpus, so the caller can refuse it by path'
      );
      /* THE REGEN RECIPES (board #27179, R1 and R2). Two folders hold different copies of one made-up
         input. The build and the ledger must read the same copy, and it is the copy of this checkout. */
      {
        const tree = join(tmp, 'tree');
        const up = join(tree, 'uploads');
        const ledger = join(tree, 'provenance', 'T.json');
        const sha = (b) => ManifestGate.fixtureSha16(new Uint8Array(b));
        mkdirSync(join(tree, 'provenance'), { recursive: true });
        writeFileSync(join(up, 'in.csv'), 'NEW rows');
        writeFileSync(join(tmp, 'decoy', 'in.csv'), 'OLD rows');
        writeFileSync(join(tmp, 'decoy', 'raw.csv'), 'RECORDING');
        writeFileSync(join(up, 'out.json'), '{}');
        ok(readFileSync(recipeInputPath(tree, 'in.csv'), 'utf8') === 'NEW rows', 'recipeInputPath: a recipe builds from the copy of THIS checkout');
        ok(readFileSync(recipeInputPath(tree, 'raw.csv'), 'utf8') === 'RECORDING', 'recipeInputPath: a recording that only the corpus holds is still found');
        ok(!existsSync(recipeInputPath(tree, 'none.csv')), 'recipeInputPath: a file no tree holds stays absent for the recipe');
        const write = (inputHashes, more) =>
          writeFileSync(ledger, JSON.stringify({ manifestHash: 'm', fixtures: { 'out.json': { manifestHash: 'm', inputs: ['in.csv'], inputHashes, outputHash: '', ...more } } }));
        const rerecord = makeRerecord({ repo: tree, node: 'T', bundle: 'T.html', fixturesDir: up, corpusDir: join(tmp, 'decoy'), ManifestGate });
        write({ 'in.csv': await sha(Buffer.from('OLD rows')) });
        ok((await rerecord.inputDrift('out.json')).drift.join() === 'in.csv', 'regen --check: a ledger with the hash of the OLD input is a difference');
        ok(JSON.parse(readFileSync(ledger, 'utf8')).fixtures['out.json'].outputHash === '', 'regen --check: the comparison writes nothing');
        await rerecord('out.json');
        ok(
          JSON.parse(readFileSync(ledger, 'utf8')).fixtures['out.json'].inputHashes['in.csv'] === (await sha(readFileSync(recipeInputPath(tree, 'in.csv')))),
          'regen: the ledger holds the hash of the file the recipe built from'
        );
        const same = await rerecord.inputDrift('out.json');
        ok(same.drift.length === 0 && same.why === null, 'CONTROL regen --check: after the write the ledger and the input agree');
        write({}, { inputs: [] });
        ok(!!(await rerecord.inputDrift('out.json')).why, 'regen --check: a record with no input says that nothing was compared');
        ok(!!(await rerecord.inputDrift('no-such.json')).why, 'regen --check: a fixture with no record says that nothing was compared');
      }
      /* Each recipe on disk, by its text: a helper that one recipe does not call leaves it on the old tree. */
      {
        const recipes = readdirSync(join(ROOT, 'tools')).filter((f) => /^regen-[a-z0-9]+-goldens\.mjs$/.test(f));
        const old = recipes.filter((f) => /path\.join\(CORPUS\b/.test(readFileSync(join(ROOT, 'tools', f), 'utf8')));
        const uses = recipes.filter((f) => /= recipeInputPath\(REPO, /.test(readFileSync(join(ROOT, 'tools', f), 'utf8')));
        ok(old.length === 0, 'no regen recipe reads an input from the corpus first', old.join(', '));
        ok(uses.length === 8, 'eight regen recipes find their inputs with recipeInputPath', uses.join(', '));
      }
      /* And one recipe as a run. The decoy holds another copy of the made-up gap wear, 1.3 times as high. */
      if (existsSync(join(ROOT, 'uploads', 'synthetic_glucodex_lingo_gap.csv'))) {
        const src = readFileSync(join(ROOT, 'uploads', 'synthetic_glucodex_lingo_gap.csv'), 'utf8');
        const high = src.replace(/,(\d+(?:\.\d+)?)(?=\r?$)/gm, (_, v) => ',' + Math.round(v * 1.3));
        ok(high !== src, 'the decoy of the gap wear holds other values, so the leg below can fail');
        writeFileSync(join(tmp, 'decoy', 'synthetic_glucodex_lingo_gap.csv'), high);
        const run = spawnSync(process.execPath, [join(ROOT, 'tools', 'regen-glucodex-goldens.mjs'), '--check'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28, env: process.env });
        ok(
          /= synthetic_glucodex_gap_golden\.node-export\.json/.test(run.stdout) && /^check: 0 fixture\(s\) moved/m.test(run.stdout),
          'regen-glucodex --check judges the wear of THIS checkout, not of the corpus override',
          `exit ${run.status} ${String(run.stdout).slice(-300)}`
        );
      }
      /* THE CALL SITES. A correct helper that a gate does not call leaves the gate on the other tree
         (row 2026-12-19-a-worktree-gate-judges-the-folds-of-the-primary), so each gate runs here
         against a decoy. Git holds no fold: the judge answers from the committed index, whatever the
         override names. A walker of fold bytes reads the local copy, or else the corpus. */
      const { corpusIdentity, sha12, TRIO } = await import('../tools/fold-generation.mjs');
      const { readFoldIndex } = await import('../tools/trio-fold-index.mjs');
      const index = readFoldIndex(ROOT);
      const folds = index ? index.paths.filter((f) => !f.endsWith('/.trio-stamp')) : [];
      ok(folds.length > 0, 'the committed index lists folds, so the leg below judges a real population', `${folds.length} files`);
      const want = sha12(folds.map((f) => `${f}\0${index.sha256Of(f).slice(0, 12)}`).join('\n'));
      const said = corpusIdentity(TRIO, { cwd: ROOT });
      ok(said?.dataDigest === want, 'fold-generation judges the index of THIS checkout, not the corpus override', `got ${said?.dataDigest}, want ${want}`);
      const env = { ...process.env };
      delete env.TEPNA_TRIO_DIR;
      const own = join(ROOT, 'uploads', 'trio');
      mkdirSync(join(tmp, 'decoy', 'trio'), { recursive: true });
      const run = spawnSync(process.execPath, [join(ROOT, 'tools', 'edge-settle.mjs')], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28, env });
      const walked = existsSync(own) ? own : join(tmp, 'decoy', 'trio');
      ok(
        String(run.stdout).includes(`nights in ${walked}\n`),
        'edge-settle walks the folds of THIS checkout, or else the corpus that the override names',
        `exit ${run.status} ${String(run.stderr).slice(0, 200)}`
      );
    } finally {
      if (saved === undefined) delete process.env.DEX_UPLOADS;
      else process.env.DEX_UPLOADS = saved;
      rmSync(tmp, { recursive: true, force: true });
    }
  }

  {
    const { embeddedStampCount: rawCount } = await import('../tools/build.mjs');
    /* ONE resolver for every leg below, so the legs cannot disagree about which bytes they read.
       The goldens are COMMITTED artifacts, so this checkout's copy wins wherever it exists and
       another tree is consulted only for a golden this one does not hold — in a checkout whose
       `uploads/` is absent every leg below used to read 0, which is the vacuity its own
       anti-vacuity legs exist to catch. */
    const goldenPath = (k) => committedUploadPath(ROOT, join('uploads', k));
    /* The gate still runs BUILD.MJS's counter — the point of these legs — and only tells it where
       each golden is. A hand-rolled count here would stop testing the exported function. */
    const embeddedStampCount = (names) => rawCount(names, null, goldenPath);
    const readGolden = (k) => {
      const p = goldenPath(k);
      return p ? readFileSync(p, 'utf8') : null;
    };
    const fx = (app) => Object.keys(JSON.parse(readFileSync(join(ROOT, 'provenance', app + '.json'), 'utf8')).fixtures || {});
    /* A golden absent from this checkout is UNKNOWN, never assigned to a shape - the same refusal
       `embeddedStampCount` makes. It is dropped from both lists and counted in neither. */
    const byShape = (app) => {
      const held = [],
        sectioned = [],
        unreadable = [];
      for (const k of fx(app)) {
        let d = null;
        try {
          d = JSON.parse(readGolden(k)); // null for a golden no tree holds — the catch below counts it in neither
        } catch {
          unreadable.push(k);
          continue;
        }
        /* The stamp sits in `measurement.<metricId>.code`, so the shape test is the presence of a
           `measurement` MAP of metric records. A golden may hold ONE record, an ARRAY of them (the
           OxyDex summaries are a series) or a `recordings` list, so the reader walks the payload
           instead of reading one fixed path - a single-path reader called four OxyDex series
           goldens sectioned when every record in them carries the stamp. */
        const hasMeasurement = (() => {
          const seen = new Set();
          const walk = (v, depth) => {
            if (depth > 4 || v == null || typeof v !== 'object' || seen.has(v)) return false;
            seen.add(v);
            if (Array.isArray(v)) return v.some((x) => walk(x, depth + 1));
            const m = v.measurement;
            if (m && typeof m === 'object' && !Array.isArray(m) && Object.keys(m).length > 0) return true;
            return Object.values(v).some((x) => walk(x, depth + 1));
          };
          return walk(d, 0);
        })();
        (hasMeasurement ? held : sectioned).push(k);
      }
      return { held, sectioned, unreadable };
    };
    for (const app of ['OxyDex', 'ECGDex', 'PpgDex']) {
      const g = byShape(app);
      ok(
        g.held.length > 0 && embeddedStampCount(g.held) === g.held.length,
        app + ' is a CARRIER: every `measurement` golden embeds code.manifestHash',
        embeddedStampCount(g.held) + ' of ' + g.held.length + (g.unreadable.length ? ' (' + g.unreadable.length + ' absent, counted in neither)' : '')
      );
      ok(embeddedStampCount(g.sectioned) === 0, app + ': a SECTIONED golden embeds no stamp, so no re-run can move one there', g.sectioned.length + ' sectioned golden(s)');
    }
    for (const app of ['HRVDex', 'GlucoDex', 'PulseDex', 'CPAPDex', 'MotionDex', 'Integrator']) {
      ok(embeddedStampCount(fx(app)) === 0, app + ' is NOT a carrier: no golden embeds code.manifestHash');
    }
    /* ANTI-VACUITY — every leg above is a count against a count, and all of them would pass if the
       reader silently returned 0 for everything (a wrong uploads root, a renamed key). */
    ok(embeddedStampCount(fx('OxyDex')) > 0, 'the reader can SEE a stamp at all (else every 0 above is vacuous)');
    ok(embeddedStampCount(['no-such-golden-9f3c.node-export.json']) === 0, 'an unreadable golden is NOT counted \u2014 absence is never claimed');
    /* …and the shape reader is vacuous too if it puts every golden on one side. ECGDex is the one
       node that holds both shapes today, so it is the only leg that can state the split exists. */
    const ecg = byShape('ECGDex');
    ok(
      ecg.held.length > 0 && ecg.sectioned.length > 0,
      'ECGDex holds BOTH shapes, so the split above is measured and not assumed',
      ecg.held.length + ' measurement / ' + ecg.sectioned.length + ' sectioned'
    );
  }

  console.log('');
  if (fails) {
    console.error(paint('\u2715 build-core tests: ' + fails + ' failure(s)', C.red));
    process.exit(1);
  }
  console.log(paint('\u2713 build-core tests PASS', C.green));
  process.exit(0);
}
main().catch((e) => {
  console.error(paint('\u2715 setup: ' + ((e && e.stack) || e), C.red));
  process.exit(2);
});
