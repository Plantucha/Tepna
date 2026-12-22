#!/usr/bin/env node
/*
 * tools/measurement-walk.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ═══════════════════════════════════════════════════════════════════════════════════════════
 * WALK A MEASUREMENT BACK TO ITS RAW INPUT — the roadmap §3 backward walk-through, as a check.
 *
 * MEASUREMENT-PROVENANCE-ROADMAP §3's done-when asks for "a written walk-through tracing ODI-4 →
 * window → channel → envelope → raw .dat" that is CHECKABLE. Prose that names hashes is a claim; this
 * tool re-derives every hop of the chain from the artifacts on disk and reports each one ✓/✗:
 *
 *   value        OxyDex: the block's number IS the element's number (stats.meanSpo2 / stats.t90pct /
 *                odi4.rate / hypoxicBurden.rate) — lineage added, nothing recomputed.
 *                ECGDex: the light export carries the number NOWHERE else, so the block is checked
 *                against a RECOMPUTE of the committed input (hrv.time.wholeRecord{HR,RMSSD,SDNN}); the
 *                rich export's own hrv.time copy is a second leg (`value.echo`)
 *   window       startTMs = the input's first stamp plus the settle floor the kernel states, endTMs = the
 *                last row a metric reads, both re-read from the input. A recording too short for the
 *                floors opens at its first stamp
 *   channel      sourceChannel is device:stream
 *   code         code.manifestHash / code.computeHash ≡ the SHIPPED node bundle (OxyDex.html / ECGDex.html),
 *                by manifest-gate.js's projection, and manifestHash ≡ provenance/<Node>.json (GATE-A)
 *   inputHash    evidence.inputHash ≡ the fixture's contentId ≡ SignalFrame.computeContentId
 *                RECOMPUTED from the committed input by the real parser
 *   envelope     RE-DERIVED from the .dat envelope on disk when there is one (session_id in the filename,
 *                artifact_sha256 vs the bytes); a null WITH a reason (a CSV; the ECG path) prints `—`
 *                and is EXCLUDED from the verdict's population — never ✓, which would be a fabricated pass
 *   raw file     the ledger's inputHashes[file] ≡ sha256[0:16] of the input bytes on disk, and its
 *                outputHash ≡ sha256[0:16] of the fixture with its code identity masked
 *
 * Every hop is derived, never read off the fixture and echoed back. A ✗ on `code` after a rebuild
 * means the fixtures were not regenerated (`node tools/regen-oxydex-goldens.mjs`); a ✗ on `inputHash`
 * means the committed input no longer decodes to the samples the block was computed over.
 *
 *   node tools/measurement-walk.mjs                       # every OxyDex + ECGDex fixture (real ones need the corpus)
 *   node tools/measurement-walk.mjs --fixture <name.json> # one
 *   node tools/measurement-walk.mjs --json                # machine-readable
 *   node tools/measurement-walk.mjs --selftest            # the plants: a wrong value / hash / contentId is CAUGHT
 *
 * THE JUDGE READING (§6 of `WRITE-ROOT-ADOPTION-2026-11-03-BRIEF.md`). The walk judges the fixtures, the
 * bundles and the `provenance/` ledgers of the checkout this file resolves. A run launched from another
 * worktree gave a verdict per fixture of a tree it never named. Each run except `--selftest` now refuses
 * with exit 2.
 * ═══════════════════════════════════════════════════════════════════════════════════════════ */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { exitForAll } from './verdict-exit.mjs';
import { resolveCorpus } from './regen-goldens-core.mjs';
import { judgeRootOrDie } from './write-root.mjs';

let REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UP = path.join(REPO, 'uploads');
const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const arg = (f) => {
  const i = argv.indexOf(f);
  return i >= 0 ? argv[i + 1] : null;
};
const req = createRequire(import.meta.url);
const ManifestGate = req(path.join(REPO, 'manifest-gate.js'));
const DexBuild = req('./build-core.js');
const { OXY_ECG_REALM } = req('./realm-manifest.js');

/* ── the ECGDex leg (MEASUREMENT-PROVENANCE-ROADMAP §12, the second emitter — #2801) ──────────────
   Same hops as OxyDex, two differences by design: `envelope` is null-with-reason on all four (the
   capture-host envelope keys on the O2Ring .dat session_id; the H10 stream carries none), and
   `value` has no element sibling to compare against on the LIGHT exports — the block IS the only
   place the number appears — so it is RE-DERIVED: the committed input is recomputed through
   ECGDex.compute({text},{rich:true}) and the block's value must equal the recomputation's
   hrv.time.wholeRecord{HR,RMSSD,SDNN}. On the RICH fixture the same number also sits in the export's
   own hrv.time block, and that echo is checked as well (a rich export whose two copies disagree is a
   broken export). */
const FIXTURES = [
  { name: 'OxyDex_2026-06-13_1056_summary.json', input: 'O2Ring S 2100_20260612230016.csv' },
  { name: 'OxyDex_2026-06-25_0439_summary.json', input: 'O2Ring S 2100_20260624222730.csv' },
  { name: 'synthetic_oxydex_golden.node-export.json', input: 'synthetic_oxydex_o2ring.csv' },
  /* The stored .dat night WITH its acquisition envelope — the one fixture whose envelope hop is
     RE-DERIVED rather than read off the fixture (residue 2026-09-21-measurement-envelope-hop-unexercised). */
  { name: 'OxyDex_2026-09-19_2245_stored_summary.json', input: 'Wellue_O2Ring-S_20260919224526_STORED.dat', envelope: 'Wellue_O2Ring-S_20260919224526_STORED.dat.meta.json' },
  { node: 'ECGDex', name: 'ECGDex_2026-06-27_equiv.node-export.json', input: 'Polar_H10_AAAAAAAA_20260617_010615_ECG_clip.txt' },
  { node: 'ECGDex', name: 'synthetic_ecgdex_golden.node-export.json', input: 'synthetic_ecgdex_h10.txt' },
  { node: 'ECGDex', name: 'synthetic_ecgdex_gapped_golden.node-export.json', input: 'synthetic_ecgdex_h10_gapped.txt' },
  { node: 'ECGDex', name: 'synthetic_ecgdex_rich_golden.node-export.json', input: 'synthetic_ecgdex_h10.txt', rich: true }
];
const NODES = {
  OxyDex: {
    bundle: 'OxyDex.html',
    ledger: 'OxyDex.json',
    regen: 'node tools/regen-oxydex-goldens.mjs',
    // the element carries each number OUTSIDE the block too — the value hop is block ≡ element
    ids: {
      meanSpo2: (el) => el.stats && el.stats.meanSpo2,
      t90: (el) => el.stats && el.stats.t90pct,
      odi4: (el) => el.odi4 && el.odi4.rate,
      hypoxicBurden: (el) => el.hypoxicBurden && el.hypoxicBurden.rate
    }
  },
  ECGDex: {
    bundle: 'ECGDex.html',
    ledger: 'ECGDex.json',
    regen: 'node tools/regen-ecgdex-goldens.mjs',
    // the light export has no sibling: the value hop is block ≡ RECOMPUTED whole-record number
    // (art.recomputed.values), and on the rich export ALSO ≡ the export's own hrv.time copy
    ids: {
      hr: (el) => el.hrv && el.hrv.time && el.hrv.time.wholeRecordHR,
      rmssd: (el) => el.hrv && el.hrv.time && el.hrv.time.wholeRecordRMSSD,
      sdnn: (el) => el.hrv && el.hrv.time && el.hrv.time.wholeRecordSDNN
    },
    recomputedOnly: true
  }
};

/* The headless OxyDex realm, in OxyDex.src.html order (same recipe as regen-oxydex-goldens). */
function realm() {
  const noop = () => {};
  const el = () => ({
    style: {},
    dataset: {},
    textContent: '',
    innerHTML: '',
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    setAttribute: noop,
    removeAttribute: noop,
    getAttribute: () => null,
    appendChild: noop,
    addEventListener: noop,
    querySelector: () => null,
    querySelectorAll: () => [],
    value: '',
    checked: false
  });
  const doc = {
    getElementById: () => el(),
    querySelector: () => el(),
    querySelectorAll: () => [],
    createElement: () => el(),
    addEventListener: noop,
    body: el(),
    head: el(),
    documentElement: { dataset: {} }
  };
  const sb = {
    document: doc,
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    navigator: { userAgent: 'node' },
    location: { search: '', href: '' },
    console,
    setTimeout,
    clearTimeout,
    addEventListener: noop
  };
  sb.window = sb;
  sb.self = sb;
  sb.globalThis = sb;
  const ctx = vm.createContext(sb);
  ctx.__DEX_NAMESPACED__ = true;
  // the OxyDex realm plus the ECGDex leg — one list, in tools/realm-manifest.js
  for (const f of OXY_ECG_REALM) vm.runInContext(DexBuild.classicify(fs.readFileSync(path.join(REPO, f), 'utf8')), ctx, { filename: f });
  return ctx;
}

/* ── the walk, as a pure function over what the caller hands it ──
   `art` = { fixtureEl, inputText, bundle:{manifestHash,computeHash}|null, ledgerManifestHash, ledgerRec,
             inputSha16, outputSha16, recomputed:{contentId,t0Ms,tEndMs}|null }
   Returns [{ hop, id?, ok, detail }]. Pure so the selftest can plant a wrong artifact and watch it fail. */
export function walk(art) {
  const out = [];
  const el = art.fixtureEl;
  const m = el && el.measurement;
  const push = (hop, ok, detail, id) => out.push({ hop, id: id || null, ok: !!ok, detail });
  /* NOT APPLICABLE BY DESIGN — a third state beside ✓ and ✗, printed `—`, counted as EXCLUDED in the
     verdict's population, never as a pass: a null envelope WITH a reason is honest, but a ✓ on it would
     be the fabricated-pass shape this walk exists to catch (Kestrel, 2026-09-22). Distinct from ∘
     (the `nd` flag — not re-derived, whatever the cause), which is NOT_RUN. */
  const na = (hop, detail, id) => out.push({ hop, id: id || null, ok: false, na: true, detail });
  /* ∘ NOT RE-DERIVED — the hop examined nothing, so the fixture reads NOT_RUN: never a pass, never a
     failure. The FLAG carries that state, because the classifier used to read the WORD `absent` out of
     the prose (`/absent/.test(h.detail)`), which coupled a hop's severity to its sentence: a reason
     naming its own cause without that word turned a ∘ into a ✗ and reded the gate over a fixture
     nothing was wrong with. Row 2026-10-26-the-digest-hop-reports-an-absent-input-when-the-digest-is-absent
     asked for the reason; the reason cannot move until the state stops riding on it. */
  const nd = (hop, detail, id) => out.push({ hop, id: id || null, ok: false, nd: true, detail });
  if (!m || typeof m !== 'object') {
    push('blocks', false, 'the fixture carries no measurement map — regenerate (' + NODES[art.node || 'OxyDex'].regen + ')');
    return out;
  }
  const node = NODES[art.node || 'OxyDex'];
  const ids = node.ids;
  for (const id of Object.keys(ids)) {
    const b = m[id];
    if (!b) {
      push('value', false, 'no block', id);
      continue;
    }
    if (node.recomputedOnly) {
      // RE-DERIVED from the committed input; the fixture's own copy (rich) is a second, weaker check
      const rec = art.recomputed;
      const rv = rec && rec.values ? rec.values[id] : undefined;
      /* THREE CAUSES, THREE REASONS. `undefined` here means the input was never read, OR the
         recompute ran and returned no whole-record block, OR it ran and returned no value for THIS
         id. Only the first is an absent input, and a reader resolving the other two against the
         corpus finds bytes the walk did in fact hash. */
      if (rv === undefined)
        nd(
          'value',
          !rec ? 'input absent — not re-derived' : !rec.values ? 'the recompute returned no whole-record block — nothing to compare' : 'the recompute returned no ' + id + ' — nothing to compare',
          id
        );
      else push('value', b.value === rv, `${b.value} ≡ recomputed wholeRecord ${rv}`, id);
      const echo = ids[id](el);
      if (echo !== undefined && echo !== null) push('value.echo', b.value === echo, `${b.value} ≡ the export's own hrv.time copy ${echo}`, id);
    } else {
      const v = ids[id](el);
      push('value', b.value === v, `${b.value} ≡ element ${v}`, id);
    }
    push('channel', typeof b.sourceChannel === 'string' && b.sourceChannel.indexOf(':') > 0, b.sourceChannel, id);
    push('basis', ['measured', 'derived', 'estimated'].includes(b.basis), b.basis, id);
  }
  const b = m.odi4 || m[Object.keys(m)[0]];
  // window — re-read from the input, not from the fixture's own t0Ms. The window names what the metric
  // READ, so it opens after the settle floor where the engine applied one. Each producer of `recomputed`
  // states its floor, and 0 says that the engine applied none. An unstated floor fails the hop.
  if (art.recomputed) {
    const opensAt = art.recomputed.t0Ms + art.recomputed.startFloorMs;
    push(
      'window',
      b.window && b.window.startTMs === opensAt && b.window.endTMs === art.recomputed.tEndMs,
      `${b.window && b.window.startTMs}→${b.window && b.window.endTMs} ≡ input ${art.recomputed.t0Ms}${art.recomputed.startFloorMs ? ` + floor ${art.recomputed.startFloorMs}` : ''}→${art.recomputed.tEndMs}`
    );
    push(
      'inputHash',
      b.evidence && b.evidence.inputHash === art.recomputed.contentId && (node.recomputedOnly ? true : el.contentId === art.recomputed.contentId),
      `${b.evidence && b.evidence.inputHash} ≡ contentId recomputed from the input ${art.recomputed.contentId}`
    );
  } else {
    nd('window', 'input absent — not re-derived');
    nd('inputHash', 'input absent — not re-derived');
  }
  // code — against the shipped artifact AND the ledger
  if (art.bundle) {
    push('code.computeHash', b.code && b.code.computeHash === art.bundle.computeHash, `${b.code && b.code.computeHash} ≡ ${node.bundle} ${art.bundle.computeHash}`);
    push('code.manifestHash', b.code && b.code.manifestHash === art.bundle.manifestHash, `${b.code && b.code.manifestHash} ≡ ${node.bundle} ${art.bundle.manifestHash}`);
    push('ledger.manifestHash', art.ledgerManifestHash === art.bundle.manifestHash, `provenance/${node.ledger} ${art.ledgerManifestHash} ≡ ${node.bundle} ${art.bundle.manifestHash}`);
  } else nd('code', node.bundle + ' absent — not re-derived');
  // envelope — RE-DERIVED when the envelope file is on disk (art.envelope), never echoed off the fixture.
  // The join the DSP makes (_attachAcqEvidence) is session_id ∈ the .dat filename; the envelope also
  // carries its own claim about the raw bytes (artifact_sha256), which the walk holds it to.
  const ev = b.evidence || {};
  if (art.envelope) {
    const env = art.envelope;
    const sid = env.sessionId;
    const joins = !!sid && typeof art.inputName === 'string' && art.inputName.indexOf(sid) >= 0;
    if (!ev.envelopeRef) push('envelope', false, 'envelope on disk (session_id ' + sid + ') but the fixture carries envelopeRef null — the join did not attach');
    else if (!joins) push('envelope', false, 'envelope session_id ' + sid + ' is not in the input filename ' + art.inputName + ' — the DSP join would not attach it');
    else push('envelope', ev.envelopeRef === sid, 'envelopeRef ' + ev.envelopeRef + ' ≡ envelope session_id ' + sid + ' (joined on the .dat filename)');
    if (env.artifactSha256 && art.inputSha256)
      push(
        'envelope.artifactSha256',
        env.artifactSha256 === art.inputSha256,
        'envelope artifact_sha256 ' + env.artifactSha256.slice(0, 16) + '… ≡ sha256(input bytes) ' + art.inputSha256.slice(0, 16) + '…'
      );
    /* THE ROW'S SITE. This guard needs BOTH the input bytes and the envelope's own claim, and the
       else named only the input — so an envelope that recorded no `artifact_sha256` reported a
       corpus the walk could not reach, over bytes it had already hashed. */ else if (!art.inputSha256) nd('envelope.artifactSha256', 'input absent — not re-derived');
    else nd('envelope.artifactSha256', 'the envelope records no artifact_sha256 — the input is present and the envelope makes no claim to hold it to');
  } else if (ev.envelopeRef) {
    if (art.envelopeExpected) nd('envelope', 'envelope file absent — not re-derived (envelopeRef ' + ev.envelopeRef + ' unverified)');
    else push('envelope', true, 'envelopeRef ' + ev.envelopeRef + ' (join on the .dat session_id)');
  } else if (typeof ev.envelopeReason === 'string' && ev.envelopeReason.length > 0) na('envelope', 'null — ' + ev.envelopeReason);
  else push('envelope', false, 'null WITHOUT a reason (∅ violation)');
  // raw file ↔ ledger
  if (art.ledgerRec) {
    const rec = art.ledgerRec;
    if (art.inputSha16) {
      // EVERY ledger input, not the first: a .dat fixture pins two (the night and its envelope).
      const files = Object.keys(rec.inputHashes || {});
      const have = art.inputSha16ByFile || (files.length ? { [files[0]]: art.inputSha16 } : {});
      for (const f of files) {
        if (have[f] == null) nd('raw.inputHash', `ledger inputHashes[${f}] — input absent — not re-derived`);
        else push('raw.inputHash', rec.inputHashes[f] === have[f], `ledger inputHashes[${f}] ${rec.inputHashes[f]} ≡ sha256[0:16](input bytes) ${have[f]}`);
      }
      if (!files.length) push('raw.inputHash', false, 'ledger record pins NO inputs');
    } else nd('raw.inputHash', 'input absent — not re-derived');
    push('raw.outputHash', rec.outputHash === art.outputSha16, `ledger outputHash ${rec.outputHash} ≡ sha256[0:16](fixture, code identity masked) ${art.outputSha16}`);
  } else push('ledger', false, 'no provenance/' + node.ledger + ' record for this fixture');
  return out;
}

/* ── ONE VERDICT PER FIXTURE — `tepna.verdict/1` (VERDICT-CONTRACT-2026-09-21 §1; this tool is a wave-1
   adopter). The ✓/∘/✗ table above is the prose; this is the API. A ✗ hop ⇒ FAIL naming the hop; a ∘ hop
   (the `nd` flag — not re-derived, whatever the cause) ⇒ NOT_RUN for the fixture, naming the hop, result null
   (nothing examined there is not a pass); all ✓ ⇒ PASS. Population is the hop count as an EQUALITY:
   checked + excluded = eligible, excluded = the ∘ hops. Pure, so the selftest can plant against it.
   The validator (`verdict.js`) is not on main yet — this writes to §1's shape; wire the call when it lands. */
export function verdictFor(fixture, hops, opts = {}) {
  const isNa = (h) => h.na === true;
  // THE FLAG, NEVER THE PROSE. `/absent/.test(h.detail)` made a hop's severity a property of its
  // sentence; `nd` is set at the push that knows the hop examined nothing.
  const isAbsent = (h) => !isNa(h) && h.ok === false && h.nd === true;
  const broken = hops.filter((h) => h.ok === false && !isAbsent(h) && !isNa(h));
  const notDerived = hops.filter(isAbsent);
  const notApplicable = hops.filter(isNa);
  const walked = hops.filter((h) => h.ok === true);
  const name = (h) => h.hop + (h.id ? '[' + h.id + ']' : '');
  /* NOT_RUN is for walking NOTHING. One hop not re-derived beside walked hops is a SHORTFALL. */
  const status = broken.length ? 'FAIL' : notDerived.length ? (walked.length === 0 ? 'NOT_RUN' : 'SHORTFALL') : walked.length ? 'PASS' : notApplicable.length ? 'NOT_APPLICABLE' : 'NOT_RUN';
  const reason =
    status === 'FAIL'
      ? broken.length + ' hop(s) do not walk back: ' + broken.map(name).join(', ')
      : !hops.length
        ? opts.absent || 'no hop was walked'
        : status === 'NOT_RUN' || status === 'SHORTFALL'
          ? notDerived.length + ' hop(s) not re-derived: ' + notDerived.map((h) => name(h) + ' (' + h.detail + ')').join('; ')
          : status === 'NOT_APPLICABLE'
            ? 'no hop applies to this fixture: ' + notApplicable.map(name).join(', ')
            : null;
  return {
    schema: 'tepna.verdict/1',
    gate: 'measurement-walk',
    status,
    scope: 'internal', // P5 — a walk over committed fixtures is repo-internal evidence, never a publishable claim
    // excluded = the hops not re-derived (∘) plus the hops not applicable by design (—); an equality
    population: { checked: walked.length + broken.length, eligible: hops.length, excluded: notDerived.length + notApplicable.length },
    criterion: { name: 'every-derived-hop-walks-back', threshold: 0, unit: 'broken hops', direction: 'eq' },
    result:
      status === 'NOT_RUN' || status === 'NOT_APPLICABLE'
        ? null
        : { broken: broken.length, walked: walked.length, notApplicable: notApplicable.map(name), hops: hops.map((h) => ({ hop: name(h), ok: h.na ? null : h.ok })) },
    evidence: ['tools/measurement-walk.mjs', 'uploads/' + fixture, 'provenance/' + (opts.ledger || 'OxyDex.json')].concat(opts.inputs || []),
    reason,
    producedBy: opts.commit
      ? { tool: 'tools/measurement-walk.mjs', commit: opts.commit }
      : { tool: 'tools/measurement-walk.mjs', commit: null, commitReason: 'git unavailable in this checkout (tarball or no .git)' },
    at: opts.at || new Date().toISOString()
  };
}

async function gather(fx, ctx) {
  /* The fixture is searched the same way its INPUT is, two lines down. Reading it from `UP` alone
     made every fixture "committed fixture absent" in a checkout with no `uploads/`, the walk
     published an empty list, and `verify:verdict-adoption` could not parse a verdict out of it. */
  const corpus = resolveCorpus(REPO);
  const fxPath = [path.join(UP, fx.name), path.join(corpus, fx.name)].find((p) => fs.existsSync(p)) || null;
  if (!fxPath) return null;
  const fixture = JSON.parse(fs.readFileSync(fxPath, 'utf8'));
  const fixtureEl = Array.isArray(fixture) ? fixture[0] : fixture;
  const inPath = [path.join(corpus, fx.input), path.join(UP, fx.input)].find((p) => fs.existsSync(p)) || null;
  const node = NODES[fx.node || 'OxyDex'];
  const bundlePath = path.join(REPO, node.bundle);
  const bundleText = fs.existsSync(bundlePath) ? fs.readFileSync(bundlePath, 'utf8') : null;
  const bundle = bundleText ? { manifestHash: await ManifestGate.manifestHashFromText(bundleText), computeHash: await ManifestGate.computeHashFromText(bundleText) } : null;
  const frag = JSON.parse(fs.readFileSync(path.join(REPO, 'provenance', node.ledger), 'utf8'));
  let recomputed = null;
  let inputSha16 = null;
  let inputSha256 = null;
  const inputSha16ByFile = {};
  if (inPath) {
    const bytes = fs.readFileSync(inPath);
    inputSha16 = await ManifestGate.fixtureSha16(new Uint8Array(bytes));
    inputSha16ByFile[fx.input] = inputSha16;
    inputSha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    if (fx.node === 'ECGDex') {
      /* The ECGDex recompute: the committed input through ECGDex.compute({text},{rich:true}) — the
         SAME public seam the regenerator and the equiv gate drive. The whole-record numbers come back
         in hrv.time.wholeRecord*, the window and inputHash on the recomputed block itself. */
      const res = ctx.ECGDex.compute({ text: bytes.toString('utf8') }, { rich: true });
      const rb = res && res.measurement && res.measurement.hr;
      const t = res && res.hrv && res.hrv.time;
      if (rb && t)
        recomputed = {
          contentId: rb.evidence && rb.evidence.inputHash,
          t0Ms: rb.window && rb.window.startTMs,
          tEndMs: rb.window && rb.window.endTMs,
          startFloorMs: 0, // the block's own window start is `t0Ms` here, so no floor is added to it
          values: { hr: t.wholeRecordHR, rmssd: t.wholeRecordRMSSD, sdnn: t.wholeRecordSDNN }
        };
    } else {
      // A stored .dat decodes through the SAME function the app's drop path uses; a CSV is text.
      const text = /\.dat$/i.test(fx.input) ? ctx.OxyDex.decodeO2RingBinToCSV(new Uint8Array(bytes), fx.input, null) : bytes.toString('utf8');
      const night = ctx.OxyDex.computeNight({ text }, fx.input);
      /* The floor comes from the kernel, not from the engine's own `computeStartMs`: that field is the
         value under test, and a copy of it would agree with any window. */
      const startFloorMs = night && night.settle && night.settle.applied ? ctx.DexKernel.EDGE_SETTLE.oxy.startSec * 1000 : 0;
      if (night) recomputed = { contentId: night.contentId, t0Ms: night.t0Ms, tEndMs: night.tEndMs, startFloorMs };
    }
  }
  // The acquisition envelope, read from disk so the hop is DERIVED: session_id (the join key) and the
  // envelope's own sha256 claim about the raw artifact.
  let envelope = null;
  if (fx.envelope) {
    const envPath = [path.join(corpus, fx.envelope), path.join(UP, fx.envelope)].find((p) => fs.existsSync(p)) || null;
    if (envPath) {
      const envBytes = fs.readFileSync(envPath);
      inputSha16ByFile[fx.envelope] = await ManifestGate.fixtureSha16(new Uint8Array(envBytes));
      const meta = JSON.parse(envBytes.toString('utf8'));
      const acq = (meta && meta.acquisition_evidence) || {};
      envelope = { sessionId: acq.session_id != null ? String(acq.session_id) : null, artifactSha256: acq.artifact_sha256 || null };
    }
  }
  return {
    node: fx.node || 'OxyDex',
    fixtureEl,
    inputPath: inPath,
    inputName: fx.input,
    bundle,
    ledgerManifestHash: frag.manifestHash,
    ledgerRec: frag.fixtures && frag.fixtures[fx.name],
    inputSha16,
    inputSha16ByFile,
    inputSha256,
    outputSha16: await ManifestGate.fixtureSha16(new Uint8Array(fs.readFileSync(fxPath))),
    recomputed,
    envelope,
    envelopeExpected: !!fx.envelope
  };
}

/** PURE. The last line and the exit of one run. The old line said "every derived hop walks back" over a
 * run that walked none, and the exit was 0. A fixture that is not on disk is NOT_RUN, so it leaves with 2.
 * A hop with no input beside walked hops stays 0, because the recordings are not in the repo, and the line
 * now counts it. Shrike 2402. */
export function runSummary(verdicts) {
  const of = (s) => verdicts.filter((v) => v.status === s);
  const exit = exitForAll(verdicts, { couldNotLook: true });
  const broken = of('FAIL').reduce((n, v) => n + v.result.broken, 0);
  if (broken) return { exit, line: `✗ ${broken} hop(s) do not walk back in ${of('FAIL').length} fixture(s) — the chain is broken` };
  const walked = verdicts.reduce((n, v) => n + v.population.checked, 0);
  const short = of('SHORTFALL');
  const none = of('NOT_RUN');
  const open = [];
  if (short.length) open.push(`${short.length} fixture(s) hold a hop that this run did not re-derive`);
  if (none.length) open.push(`${none.length} fixture(s) were not examined: ${none.map((v) => v.reason).join('; ')}`);
  if (!walked) return { exit, line: '⏱ UNEXAMINED — no hop was walked' + (open.length ? '; ' + open.join('; ') : '') };
  return { exit, line: `${open.length ? '∘' : '✓'} ${walked} hop(s) walk back to the artifacts on disk` + (open.length ? ', and ' + open.join('; ') : '') };
}

/** PURE. Why a `--fixture` value selects nothing, or null. */
export function fixtureRefusal(argvList, names) {
  const i = argvList.indexOf('--fixture');
  if (i < 0) return null;
  const v = argvList[i + 1];
  if (v && names.includes(v)) return null;
  return (v && !v.startsWith('--') ? `no fixture has the name ${v}` : '--fixture needs a name') + `. The names are:\n  ${names.join('\n  ')}`;
}

async function selftest() {
  const mk = () => {
    const code = { manifestHash: 'aaaaaaaaaaaa', computeHash: 'bbbbbbbbbbbb' };
    const block = (id, value, basis) => ({
      metricId: id,
      value,
      window: { startTMs: 1000, endTMs: 5000 },
      sourceChannel: 'O2Ring:spo2',
      code,
      evidence: { envelopeRef: null, inputHash: 'c0ffee000000', envelopeReason: 'no envelope (selftest)' },
      basis
    });
    const el = {
      contentId: 'c0ffee000000',
      stats: { meanSpo2: 96.1, t90pct: 0.3 },
      odi4: { rate: 2.5 },
      hypoxicBurden: { rate: 1.1 },
      measurement: { meanSpo2: block('meanSpo2', 96.1, 'measured'), t90: block('t90', 0.3, 'measured'), odi4: block('odi4', 2.5, 'derived'), hypoxicBurden: block('hypoxicBurden', 1.1, 'derived') }
    };
    return {
      fixtureEl: el,
      bundle: { manifestHash: 'aaaaaaaaaaaa', computeHash: 'bbbbbbbbbbbb' },
      ledgerManifestHash: 'aaaaaaaaaaaa',
      ledgerRec: { inputHashes: { 'in.csv': '0123456789abcdef' }, outputHash: 'fedcba9876543210' },
      inputSha16: '0123456789abcdef',
      outputSha16: 'fedcba9876543210',
      recomputed: { contentId: 'c0ffee000000', t0Ms: 1000, tEndMs: 5000, startFloorMs: 0 }
    };
  };
  const fails = [];
  let ran = 0;
  const check = (name, cond) => {
    ran += 1;
    if (!cond) fails.push(name);
  };
  const allOk = (r) => r.every((x) => x.ok === true || x.na === true);
  const isNa = (r, hop) => r.some((x) => x.hop === hop && x.na === true);
  /* ✗ ONLY. A ∘ hop and a — hop both carry `ok === false`, so the loose form let a plant that meant
     "this hop breaks" pass over a hop that examined nothing. */
  const failsOn = (r, hop) => r.some((x) => x.hop === hop && x.ok === false && x.nd !== true && x.na !== true);
  const isNd = (r, hop, id) => r.some((x) => x.hop === hop && x.nd === true && (id === undefined || x.id === id));
  const detailOf = (r, hop, id) => (r.find((x) => x.hop === hop && (id === undefined || x.id === id)) || {}).detail || '';
  // 1 · anti-vacuity: a consistent chain walks green on every hop, and every hop RAN
  const clean = walk(mk());
  check('consistent chain → every hop ✓ (or — where not applicable by design)', allOk(clean));
  check('a null envelope WITH a reason is — (not applicable), never ✓', isNa(clean, 'envelope') && !clean.some((x) => x.hop === 'envelope' && x.ok === true));
  check(
    'every hop ran (denominator)',
    ['value', 'window', 'inputHash', 'code.computeHash', 'code.manifestHash', 'ledger.manifestHash', 'envelope', 'raw.inputHash', 'raw.outputHash'].every((h) => clean.some((x) => x.hop === h))
  );
  // 2 · plants — each hop must be the one that catches its own corruption
  let a = mk();
  a.fixtureEl.measurement.odi4.value = 2.6;
  check('PLANT value drift → value ✗', failsOn(walk(a), 'value'));
  a = mk();
  a.bundle.computeHash = 'dddddddddddd';
  check('PLANT rebuilt bundle without regen → code.computeHash ✗', failsOn(walk(a), 'code.computeHash') && !failsOn(walk(a), 'value'));
  a = mk();
  a.recomputed.contentId = 'deadbeef0000';
  check('PLANT input no longer decodes to the same samples → inputHash ✗', failsOn(walk(a), 'inputHash'));
  a = mk();
  a.recomputed.tEndMs = 6000;
  check('PLANT window edge off the input → window ✗', failsOn(walk(a), 'window'));
  a = mk();
  a.recomputed.startFloorMs = 500;
  check('PLANT a settle floor the window ignores → window ✗', failsOn(walk(a), 'window'));
  for (const id of Object.keys(a.fixtureEl.measurement)) a.fixtureEl.measurement[id].window.startTMs = 1500;
  check('a window that opens after the settle floor walks back', !failsOn(walk(a), 'window'));
  a.recomputed.startFloorMs = 0;
  check('PLANT a window cut at its start with no floor → window ✗', failsOn(walk(a), 'window'));
  a = mk();
  delete a.recomputed.startFloorMs;
  check('PLANT a producer that states no floor → window ✗', failsOn(walk(a), 'window'));
  a = mk();
  a.inputSha16 = '0000000000000000';
  check('PLANT raw bytes changed under the ledger → raw.inputHash ✗', failsOn(walk(a), 'raw.inputHash'));
  a = mk();
  a.inputSha16ByFile = { 'in.csv': '0123456789abcdef', 'in.meta.json': '0000000000000000' };
  a.ledgerRec.inputHashes['in.meta.json'] = '1111111111111111';
  check(
    'PLANT a SECOND ledger input (the envelope) changed → raw.inputHash ✗ on that file, not only the first',
    walk(a).some((x) => x.hop === 'raw.inputHash' && x.ok === false && /in\.meta\.json/.test(x.detail))
  );
  a = mk();
  a.outputSha16 = '0000000000000000';
  check('PLANT fixture bytes changed under the ledger → raw.outputHash ✗', failsOn(walk(a), 'raw.outputHash'));
  a = mk();
  a.ledgerManifestHash = 'eeeeeeeeeeee';
  check('PLANT ledger ≠ bundle → ledger.manifestHash ✗', failsOn(walk(a), 'ledger.manifestHash'));
  a = mk();
  delete a.fixtureEl.measurement.odi4.evidence.envelopeReason;
  check('PLANT null envelopeRef without a reason → envelope ✗ (∅)', failsOn(walk(a), 'envelope'));
  a = mk();
  a.fixtureEl.measurement.odi4.evidence.envelopeRef = 'S8AW2100-20260612';
  check(
    'an attached envelope walks ✓ by its session_id',
    walk(a).some((x) => x.hop === 'envelope' && x.ok && x.detail.includes('S8AW2100'))
  );
  // 3 · the DERIVED envelope hop — an envelope on disk is held to the join AND to its own sha256 claim
  const mkEnv = () => {
    const e = mk();
    e.inputName = 'Wellue_O2Ring-S_20260919224526_STORED.dat';
    e.inputSha256 = 'ab'.repeat(32);
    e.envelope = { sessionId: '20260919224526', artifactSha256: 'ab'.repeat(32) };
    e.envelopeExpected = true;
    e.fixtureEl.measurement.odi4.evidence.envelopeRef = '20260919224526';
    return e;
  };
  const envClean = walk(mkEnv());
  check(
    'an envelope on disk walks ✓ by re-derivation (session_id joins the filename)',
    envClean.some((x) => x.hop === 'envelope' && x.ok === true && /≡ envelope session_id/.test(x.detail))
  );
  check(
    "…and the envelope's artifact_sha256 is held to the input bytes",
    envClean.some((x) => x.hop === 'envelope.artifactSha256' && x.ok === true)
  );
  a = mkEnv();
  a.envelope.sessionId = '20260919999999';
  check('PLANT corrupted envelope session_id → envelope ✗ (the join would not attach)', failsOn(walk(a), 'envelope'));
  a = mkEnv();
  a.fixtureEl.measurement.odi4.evidence.envelopeRef = null;
  a.fixtureEl.measurement.odi4.evidence.envelopeReason = 'no envelope';
  check('PLANT envelope on disk but fixture carries envelopeRef null → envelope ✗ (the join did not attach)', failsOn(walk(a), 'envelope'));
  a = mkEnv();
  a.envelope.artifactSha256 = 'cd'.repeat(32);
  check('PLANT envelope claims a different artifact sha256 → envelope.artifactSha256 ✗', failsOn(walk(a), 'envelope.artifactSha256'));
  a = mkEnv();
  a.envelope = null;
  check(
    'envelope EXPECTED but file absent → envelope ∘ (not re-derived), never ✓',
    walk(a).some((x) => x.hop === 'envelope' && x.ok === false && /absent/.test(x.detail))
  );
  /* ── THE DIGEST HOP NAMES ITS OWN CAUSE ───────────────────────────────────────────────────────
     Row 2026-10-26-the-digest-hop-reports-an-absent-input-when-the-digest-is-absent. One guard needs
     two things, so one reason stood for two causes. Both directions, because a reason that fires on
     everything names nothing. */
  a = mkEnv();
  a.inputSha256 = null;
  check('digest hop · input absent → ∘ naming the ABSENT INPUT', isNd(walk(a), 'envelope.artifactSha256') && /input absent/.test(detailOf(walk(a), 'envelope.artifactSha256')));
  a = mkEnv();
  a.envelope.artifactSha256 = null;
  check(
    'digest hop · input present and the envelope records no artifact_sha256 → ∘ naming the ENVELOPE, never the input',
    isNd(walk(a), 'envelope.artifactSha256') &&
      /envelope records no artifact_sha256/.test(detailOf(walk(a), 'envelope.artifactSha256')) &&
      !/input absent/.test(detailOf(walk(a), 'envelope.artifactSha256'))
  );
  check(
    'REGRESSION · that reason carries no `absent`, and the hop still reads ∘ — the state is the flag, not the sentence',
    !/absent/.test(detailOf(walk(a), 'envelope.artifactSha256')) && verdictFor('x.json', walk(a)).status === 'SHORTFALL'
  );
  check(
    'ANTI-VACUITY · a genuinely BROKEN hop still reads ✗ under the flag, so the classifier did not flatten to ∘',
    (function () {
      const b = mkEnv();
      b.envelope.artifactSha256 = 'cd'.repeat(32);
      return verdictFor('x.json', walk(b)).status === 'FAIL' && failsOn(walk(b), 'envelope.artifactSha256');
    })()
  );
  // 4 · the verdict object — FAIL names the hop, NOT_RUN names the hop, PASS carries no reason
  const vPass = verdictFor('x.json', envClean, { commit: 'abc1234', at: '2026-09-21T00:00:00Z' });
  try {
    const Verdict = req(path.join(REPO, 'verdict.js'));
    const vv = Verdict.validate(vPass);
    check('VERDICT the PASS object validates under verdict.js: ' + (vv.errors || []).join(' | '), vv.ok);
    const vn = Verdict.validate(
      verdictFor(
        'x.json',
        envClean.map((h) => (h.hop === 'envelope' ? { ...h, ok: false, nd: true, detail: 'input absent — not re-derived' } : h)),
        { commit: null }
      )
    );
    check('VERDICT a NOT_RUN object validates under verdict.js (commit null carries commitReason): ' + (vn.errors || []).join(' | '), vn.ok);
  } catch (e) {
    check('verdict.js loadable for the selftest: ' + e.message, false);
  }
  check(
    'VERDICT clean walk → PASS with reason null and an equality population',
    vPass.status === 'PASS' && vPass.reason === null && vPass.population.checked + vPass.population.excluded === vPass.population.eligible && vPass.population.excluded === 0
  );
  const vNa = verdictFor('x.json', clean);
  check(
    'VERDICT a — hop (null envelope with reason) is EXCLUDED and the fixture still PASSes',
    vNa.status === 'PASS' && vNa.population.excluded === 1 && vNa.result.notApplicable.join(',') === 'envelope' && vNa.population.checked + 1 === vNa.population.eligible
  );
  a = mkEnv();
  a.envelope.sessionId = '20260919999999';
  const vFail = verdictFor('x.json', walk(a));
  check('VERDICT a ✗ hop → FAIL naming the hop', vFail.status === 'FAIL' && /envelope/.test(vFail.reason) && vFail.result && vFail.result.broken === 1);
  a = mkEnv();
  a.envelope = null;
  const vNotRun = verdictFor('x.json', walk(a));
  check(
    'VERDICT a ∘ hop beside walked hops → SHORTFALL naming the hop, walked hops in result, excluded counted',
    vNotRun.status === 'SHORTFALL' && /envelope/.test(vNotRun.reason) && vNotRun.result.walked > 0 && vNotRun.population.excluded === 1
  );
  const vNone = verdictFor('x.json', [{ hop: 'envelope', ok: false, nd: true, detail: 'absent' }]);
  check('VERDICT no hop walked → NOT_RUN with a null result', vNone.status === 'NOT_RUN' && vNone.result === null && vNone.population.checked === 0);
  // 5 · the ECGDex leg — value is RE-DERIVED (no element sibling on a light export), echo on the rich one
  const mkEcg = (rich) => {
    const code = { manifestHash: 'aaaaaaaaaaaa', computeHash: 'bbbbbbbbbbbb' };
    const block = (id, value) => ({
      metricId: id,
      value,
      window: { startTMs: 1000, endTMs: 5000 },
      sourceChannel: 'H10:ecg',
      code,
      evidence: { envelopeRef: null, inputHash: 'c0ffee000000', envelopeReason: 'no acquisition envelope joins the ECG path' },
      basis: 'derived'
    });
    const el = { measurement: { hr: block('hr', 59.6), rmssd: block('rmssd', 35.9), sdnn: block('sdnn', 28.2) } };
    if (rich) el.hrv = { time: { wholeRecordHR: 59.6, wholeRecordRMSSD: 35.9, wholeRecordSDNN: 28.2 } };
    return {
      node: 'ECGDex',
      fixtureEl: el,
      bundle: { manifestHash: 'aaaaaaaaaaaa', computeHash: 'bbbbbbbbbbbb' },
      ledgerManifestHash: 'aaaaaaaaaaaa',
      ledgerRec: { inputHashes: { 'in.txt': '0123456789abcdef' }, outputHash: 'fedcba9876543210' },
      inputSha16: '0123456789abcdef',
      inputSha16ByFile: { 'in.txt': '0123456789abcdef' },
      outputSha16: 'fedcba9876543210',
      recomputed: { contentId: 'c0ffee000000', t0Ms: 1000, tEndMs: 5000, startFloorMs: 0, values: { hr: 59.6, rmssd: 35.9, sdnn: 28.2 } }
    };
  };
  const ecgLight = walk(mkEcg(false)),
    ecgRich = walk(mkEcg(true));
  check(
    'ECGDex light export → every hop ✓ or —, value re-derived from the recompute',
    allOk(ecgLight) && ecgLight.some((x) => x.hop === 'value' && x.id === 'hr' && x.ok === true && /recomputed/.test(x.detail))
  );
  check('ECGDex light export carries NO value.echo hop (there is no sibling to echo)', !ecgLight.some((x) => x.hop === 'value.echo'));
  check('ECGDex rich export → value.echo ✓ against its own hrv.time copy', allOk(ecgRich) && ecgRich.filter((x) => x.hop === 'value.echo' && x.ok === true).length === 3);
  check('ECGDex envelope is — (null with the ECG-path reason), never ✓', isNa(ecgLight, 'envelope') && isNa(ecgRich, 'envelope'));
  a = mkEcg(false);
  a.recomputed.values.rmssd = 36.4;
  check(
    'PLANT ECGDex block ≠ recomputed wholeRecord → value ✗ on THAT id',
    walk(a).some((x) => x.hop === 'value' && x.id === 'rmssd' && x.ok === false) && !walk(a).some((x) => x.hop === 'value' && x.id === 'hr' && x.ok === false)
  );
  a = mkEcg(true);
  a.fixtureEl.hrv.time.wholeRecordSDNN = 29.9;
  check('PLANT ECGDex rich export whose own hrv.time copy disagrees with the block → value.echo ✗', failsOn(walk(a), 'value.echo') && !failsOn(walk(a), 'value'));
  a = mkEcg(false);
  a.recomputed = null;
  check(
    'ECGDex input absent → value ∘ (not re-derived), never ✓',
    walk(a)
      .filter((x) => x.hop === 'value')
      .every((x) => x.ok === false && /absent/.test(x.detail))
  );
  /* AND THE RECOMPUTE'S OWN SILENCE IS NOT THE INPUT'S ABSENCE. `values[id]` comes back undefined
     when the input was never read, when the recompute returned no whole-record block, and when it
     returned the block without THIS metric — three causes under one sentence before this row. */
  a = mkEcg(false);
  delete a.recomputed.values.sdnn;
  check(
    'ECGDex · the recompute returns no sdnn → value[sdnn] ∘ naming sdnn, and the other two still ✓',
    isNd(walk(a), 'value', 'sdnn') &&
      /returned no sdnn/.test(detailOf(walk(a), 'value', 'sdnn')) &&
      !/input absent/.test(detailOf(walk(a), 'value', 'sdnn')) &&
      walk(a).filter((x) => x.hop === 'value' && x.ok === true).length === 2
  );
  a = mkEcg(false);
  delete a.recomputed.values;
  check(
    'ECGDex · the recompute returns no whole-record block → every value ∘ naming the block, never the input',
    walk(a)
      .filter((x) => x.hop === 'value')
      .every((x) => x.nd === true && /no whole-record block/.test(x.detail) && !/input absent/.test(x.detail))
  );
  a = mk();
  delete a.fixtureEl.measurement;
  check('PLANT no blocks → blocks ✗, nothing else claimed', failsOn(walk(a), 'blocks') && walk(a).length === 1);
  a = mk();
  a.recomputed = null;
  check(
    'absent input → window/inputHash NOT claimed (null, not ✓)',
    walk(a)
      .filter((x) => x.hop === 'window' || x.hop === 'inputHash')
      .every((x) => x.ok === false && /absent/.test(x.detail))
  );
  /* Shrike 1875 and 2402 — a run that walked nothing is not a pass */
  const naOnly = verdictFor('x.json', [{ hop: 'envelope', ok: null, na: true, detail: 'no envelope joins' }]);
  check(
    'VERDICT only not-applicable hops → NOT_APPLICABLE with a null result and a reason',
    naOnly.status === 'NOT_APPLICABLE' && naOnly.result === null && /envelope/.test(naOnly.reason) && naOnly.population.checked === 0
  );
  const noHop = verdictFor('x.json', [], { absent: 'x.json — committed fixture absent' });
  check('VERDICT no hop at all → NOT_RUN that names the absent fixture', noHop.status === 'NOT_RUN' && noHop.result === null && /absent/.test(noHop.reason));
  const okV = verdictFor('y.json', [{ hop: 'value', ok: true }]);
  const shortV = verdictFor('z.json', [
    { hop: 'value', ok: true },
    { hop: 'window', ok: false, nd: true, detail: 'input absent' }
  ]);
  const failV = verdictFor('w.json', [{ hop: 'value', ok: false }]);
  check('RUN an absent fixture beside a clean one exits 2 and the line names it', runSummary([okV, noHop]).exit === 2 && /x\.json/.test(runSummary([okV, noHop]).line));
  check(
    'RUN a hop with no input keeps exit 0, and the line never claims every hop',
    runSummary([okV, shortV]).exit === 0 && /^∘ 2 hop.*1 fixture\(s\) hold a hop/.test(runSummary([okV, shortV]).line)
  );
  check('RUN nothing walked → UNEXAMINED', runSummary([noHop]).exit === 2 && /UNEXAMINED/.test(runSummary([noHop]).line));
  check('RUN no verdict at all exits 2', runSummary([]).exit === 2);
  check('RUN a broken hop outranks an absent fixture', runSummary([failV, noHop]).exit === 1 && /^✗ 1 hop/.test(runSummary([failV, noHop]).line));
  check('CONTROL a clean run exits 0 with ✓', runSummary([okV]).exit === 0 && /^✓ 1 hop/.test(runSummary([okV]).line));
  /* THE REAL WINDOW, over the two committed synthetic inputs. No gate read the exit of a real walk, and the
     settle floor moved the OxyDex window two days before anybody saw this hop fail. Only the `window` hop is
     asserted: the `code` hops need a built bundle, and a pull request carries none. */
  const ctx = realm();
  for (const name of ['synthetic_oxydex_golden.node-export.json', 'synthetic_ecgdex_golden.node-export.json']) {
    const art = await gather(
      FIXTURES.find((f) => f.name === name),
      ctx
    );
    const win = art ? walk(art).find((x) => x.hop === 'window') : null;
    check(`REAL ${name} → its window walks back to the committed input`, !!win && win.ok === true);
  }
  check('FIXTURE an unknown name is refused', /no fixture has the name q/.test(fixtureRefusal(['--fixture', 'q'], ['a'])));
  check('FIXTURE a flag with no name is refused', /needs a name/.test(fixtureRefusal(['--fixture'], ['a'])) && /needs a name/.test(fixtureRefusal(['--fixture', '--json'], ['a'])));
  check('CONTROL a known name, and no flag, are accepted', fixtureRefusal(['--fixture', 'a'], ['a']) === null && fixtureRefusal([], ['a']) === null);
  if (fails.length) {
    console.log(fails.map((f) => '  ✗ ' + f).join('\n'));
    console.log(`${fails.length} failed of ${ran}`);
    process.exit(1);
  }
  console.log(`all ${ran} selftests passed`);
}

async function main() {
  if (has('--selftest')) return selftest();
  const refused = fixtureRefusal(
    argv,
    FIXTURES.map((f) => f.name)
  );
  if (refused) {
    console.error('measurement-walk: ' + refused);
    process.exit(2);
  }
  /* The verdicts judge the checkout of the run, so a run from another checkout refuses here. */
  REPO = judgeRootOrDie(import.meta.url);
  const only = arg('--fixture');
  const ctx = realm();
  const report = [];
  for (const fx of FIXTURES) {
    if (only && fx.name !== only) continue;
    const art = await gather(fx, ctx);
    if (!art) {
      report.push({ fixture: fx.name, inputs: [], hops: [], absent: fx.name + ' — committed fixture absent' });
      if (!has('--json')) console.log(`∘ ${fx.name} — committed fixture absent`);
      continue;
    }
    const hops = walk(art);
    report.push({ fixture: fx.name, input: art.inputPath, ledger: NODES[art.node].ledger, inputs: [fx.input].concat(fx.envelope ? [fx.envelope] : []).map((f) => 'uploads/' + f), hops });
    if (has('--json')) continue;
    console.log(`\n▸ ${fx.name}  ←  ${art.inputPath ? path.basename(art.inputPath) : fx.input + ' (ABSENT — real recording, gitignored)'}`);
    for (const h of hops) {
      const mark = h.ok === true ? '✓' : h.na ? '—' : h.nd ? '∘' : '✗';
      console.log(`  ${mark} ${h.hop}${h.id ? ' [' + h.id + ']' : ''}  ${h.detail}`);
    }
  }
  let commit = null;
  try {
    commit = req('node:child_process').execSync('git rev-parse --short HEAD', { cwd: REPO, encoding: 'utf8' }).trim();
  } catch (_) {
    /* no git ⇒ commit null, stated as such */
  }
  const verdicts = report.map((r) => verdictFor(r.fixture, r.hops, { inputs: r.inputs, ledger: r.ledger, commit, absent: r.absent }));
  if (has('--json')) {
    // ONE fixture ⇒ ONE object (what a manifest `emits.cmd` reads); several ⇒ an array of objects.
    console.log(JSON.stringify(only && verdicts.length === 1 ? verdicts[0] : verdicts, null, 2));
  }
  // Under --json stdout is ONE parseable document (the verdicts); the human line goes to stderr.
  const sum = runSummary(verdicts);
  (has('--json') ? console.error : console.log)('\n' + sum.line);
  process.exit(sum.exit);
}
main().catch((e) => {
  console.error(e && e.stack ? e.stack : e);
  process.exit(2);
});
