#!/usr/bin/env node
/*
 * tools/consensus-refpick-dissent.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 * Licensed under the Apache License, Version 2.0. See LICENSE and NOTICE at the
 * project root, or http://www.apache.org/licenses/LICENSE-2.0
 * ══════════════════════════════════════════════════════════════════════════════════════════════
 * A DISSENTING LED CAN WIN THE REFERENCE PICK, AND NOBODY HAD READ THE WINNER.
 *
 * `consensusBeats(perChannel, refIdx, fs)` votes in the peak domain and then derives EVERY foot on
 * the single channel `refIdx` names. Row 2026-11-01-a-dissenting-led-can-win-the-consensus-reference-pick
 * says the pick can land on a channel detected upside down, which turns a lost vote into feet taken
 * from the opposite phase of the pulse. Its sibling row
 * 2026-11-01-the-consensus-polarity-wiring-reached-one-of-ten-callers holds the wiring half.
 *
 * TWO QUESTIONS, AND THE FIRST ONE DECIDES WHO THE SECOND IS ABOUT.
 *
 *   --census   WHICH RULE picks the reference at each `consensusBeats` call site. The row cites one
 *              rule (an argmax over per-channel peak counts). The shipped path uses another
 *              (`pickChannel`, which ranks by pulse-band SNR). Both are live, so a figure measured
 *              on one rule says nothing about a caller using the other. Every site also carries a
 *              DECLARED rule (`DECLARED_PICKS`), and the census reds a site whose read rule differs
 *              from its declaration, a site the table does not name, and a declared file no call
 *              site answers for.
 *   --dir      HOW OFTEN the pick lands on a dissenter, measured per rule on the real nights, with
 *              the channels detected the way a caller that applies no polarity decision sees them.
 *
 * THE POPULATION IS THE CALL SITE, AND IT IS NOT RE-DERIVED HERE. `scanFiles`, `findCalls` and
 * `argAt` come from `tools/consensus-polarity-wiring.mjs`, which already owns this population: two
 * listers over one `SCAN` would be the drift that module's own limits section warns about.
 *
 * THE BINDING IS THE BOUND. A pick rule is read between the binding of the reference identifier and
 * the call that consumes it — never over a fixed character window, which reads the next function
 * (row 2026-11-01-the-flag-arity-scan-bounds-a-helper-body-at-column-0, and the same trap measured
 * on a 2200-char window in a badge sweep). A pick this scan cannot name reads `unknown` and FAILS
 * rather than passing quietly: an unnamed rule is a pick nobody has checked.
 *
 * ∅ THE MEASUREMENT REPORTS PRE-CORRECTION STATE ON PURPOSE. `applyConsensusPolarity` makes the
 * signs unanimous BY CONSTRUCTION, so a dissenter read after it has run is a dissenter nobody can
 * see. Every figure here is taken from `detectChannel` on each channel's own orientation, which is
 * exactly what the nine non-applying callers hold when they pick.
 *
 * CLI: --census (default) · --dir <captures> [--max N] · --json · --selftest · --verdict-sample
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { maskNonCode } from './argv-reads.mjs';
import { dissentOf, dissentStampLine, dissentStampOf, dissentTally, dissentTallyLine, refpickOf, refpickStampLine, refpickTally, refpickTallyLine, signsOf } from './consensus-dissent-core.mjs';
import { argAt, findCalls, scanFiles } from './consensus-polarity-wiring.mjs';
import { gitCommitOf, populationVerdict, ruleLine, snapshotEntries } from './corpus-scope-core.mjs';
import { runsSidecarPath } from './trio-fold-validity.mjs';
import { makeVerdict, printVerdict } from './verdict-emit.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TOOL = 'tools/consensus-refpick-dissent.mjs';
const GATE = 'consensus-refpick';
const CONSUMER = 'consensusBeats';
/* The reference is the SECOND argument of `consensusBeats(perChannel, refIdx, fs)`. */
const REF_ARG = 1;
const PPG_RE = /(?:VeritySense|Polar_Sense).*_PPG\.txt$/i;
const PPG_UNIT = 'PPG files';
const MAX_NIGHTS = 18;

/* ── the pick rules, named ───────────────────────────────────────────────────────────────────── */

/* The vocabulary is CLOSED, and `unknown` is a member of it rather than an absence: a site whose
   rule cannot be read must be visible in the census, never dropped from it. */
export const PICK_RULES = ['peak-argmax', 'variance-argmax', 'snr-pick', 'snr-pick-guarded', 'snr-pick-voter-held', 'literal', 'unknown'];
/* A rebinding guard may sit between the pick and the consumer; four hops is far more than any live
   caller writes, and a cap is what keeps a cycle from spinning. */
export const CHAIN_HOPS = 4;

/* ── the declared pick, per call site ────────────────────────────────────────────────────────── */

/* 🔴 THE DECLARATION IS A FREEZE, NOT AN ENDORSEMENT. Row
   2026-11-03-three-pick-rules-disagree-on-the-consensus-reference-on-thirty-seven-nights measured
   three live rules over these call sites, disagreeing about which channel is the reference on 37 of
   54 nights. This table writes down the rule each site HOLDS today, so the divergence stops widening
   quietly: a new call site, a site whose rule changes, and a stale entry each red until an author
   moves the table on purpose. IT REPAIRS NOTHING. Nine sites still read a peak-count argmax while
   the shipped path reads `SHIPPED_RULE`, and that comparability half stays the row's, not this
   table's.

   🔴 A SITE IS KEYED BY FILE, NOT BY LINE. A line number moves on every edit above the call, so a
   line-keyed table would red this gate on diffs that change no pick at all. Each declared file
   carries exactly one call today. A second call in one file must read the same rule, or an author
   splits the entry by hand and says which call got which rule. */
/* 🔴 THE SHIPPED RULE MOVED ON 2026-12-03, AND THE DELEGATE DID NOT. `ppgdex-dsp.js` now holds the
   SNR pick to the beat vote: `voterRefIdx` moves the reference off a column whose own detector placed
   no plausible cadence. So the shipped path reads `snr-pick-voter-held`, and
   `consensus-dissent-core.mjs#refpickOf` still implements `GUARDED_RULE` only. The two names record
   that gap rather than hiding it under one word: a PAT leg that declares the guarded rule reproduces
   the shipped pick up to the voter guard, and no further. Every published PAT figure was measured
   under the guarded rule, so those legs keep it. */
export const GUARDED_RULE = 'snr-pick-guarded';
export const SHIPPED_RULE = 'snr-pick-voter-held';
export const DECLARED_PICKS = {
  'pat-feasibility-worker.js': 'peak-argmax',
  'ppgdex-dsp.js': SHIPPED_RULE,
  'sensor-trio-worker.js': 'variance-argmax',
  'tools/beat-correspondence.mjs': 'snr-pick-guarded',
  'tools/beat-leg-closure.mjs': 'peak-argmax',
  'tools/pat-axis-leg-audit.mjs': 'peak-argmax',
  'tools/pat-finger-coupler.mjs': 'peak-argmax',
  'tools/pat-host-offset.mjs': 'snr-pick-guarded',
  'tools/pat-literature-spec.mjs': 'peak-argmax',
  'tools/pat-matchrate-strict.mjs': GUARDED_RULE,
  'tools/pat-ppg-ppg-control.mjs': 'peak-argmax',
  'tools/ppg-foot-consensus-e1.mjs': 'snr-pick',
  'tools/ppg-fusion-e3.mjs': 'snr-pick'
};
/* 🔴 THE SITES THAT CANNOT NAME THEIR RULE, each with the reason (brief
   `CONSENSUS-REFPICK-FOLLOWUPS-2026-11-06-BRIEF.md` §0). Every OTHER declared file must call
   `refpickOf`, and the selftest holds the live tree to that complement. So a reverted conversion reds
   here, and a NEW call site forces its author to choose: delegate, or write the reason down. A count
   cannot carry this, because `named + inferred` stays equal when one site swaps with another. */
export const INFERRED_SITES = {
  'pat-feasibility-worker.js': 'a worker loaded by importScripts, so it imports no module from tools/',
  'ppgdex-dsp.js': 'inlined into the bundles, so it imports no module from tools/',
  'sensor-trio-worker.js': 'a worker loaded by importScripts, same bar',
  'tools/ppg-foot-consensus-e1.mjs': 'it calls the shipped pickChannel, so the scan reads its rule off the callee',
  'tools/ppg-fusion-e3.mjs': 'it calls the shipped pickChannel, so the scan reads its rule off the callee'
};
/* The states a census row can hold against the table. `undeclared` and `diverged` are the two the
   row asked for; `declared` is the quiet case. */
export const DECLARATION_STATES = ['declared', 'undeclared', 'diverged'];
/* HOW the rule was read, which is the row's own progress metric: `named` means the site passes its
   rule to `refpickOf` as a literal, so the scan reads a declaration. `inferred` means the scan
   recognised a comparison, a constant or nothing — the state every site held before this. A
   `literal` reference and an `unknown` one are both `inferred`, because neither writes a rule NAME
   at the site. */
export const READ_SOURCES = ['named', 'inferred'];

/* 🔴 AN ARGMAX IS A COMPARISON THAT ASSIGNS THE INDEX, NOT A MENTION OF THE SCORE. A first cut read
   `.peaks.length >` anywhere in the region and called `ppgdex-dsp.js` a peak-count pick, because the
   harmonic guard's own input computes `pc.peaks.length > 10` — a THRESHOLD. Requiring the running
   best to be an identifier drops that, and requiring the index to be assigned AFTER the comparison
   drops the binding statement itself, which otherwise satisfies the assignment test vacuously. */
const ARGMAX_SCORES = [
  { rule: 'peak-argmax', re: /\.peaks\.length\s*>\s*[A-Za-z_$]/g },
  { rule: 'variance-argmax', re: /\bv\s*>\s*[A-Za-z_$]/g }
];
const SNR_PICK_RE = /\bsel\.idx\b|\bpickChannel\s*\(/;
const GUARD_SRC = 'harmonicOutlierRefIdx';
/* The second rebinding guard. It reads the same chain hop as the first, and it carries its own flag,
   because it moves the pick by a DIFFERENT question: the first asks which channels agree on a rate,
   and this one asks whether the picked channel certified a cadence at all. */
const VOTER_SRC = 'voterRefIdx';

/* The last binding of `name` that sits before `before`, on the masked copy so a binding inside a
   string or a comment cannot win. Returns null when the file binds the name nowhere earlier — a
   parameter, a worker message or a destructured field, all of which this scan declines to guess. */
export function bindingBefore(masked, name, before) {
  const re = new RegExp(`\\b(?:const|let|var)\\s+${name}\\b`, 'g');
  let last = null;
  for (let m = re.exec(masked); m && m.index < before; m = re.exec(masked)) last = m.index;
  return last;
}

/* Which running maximum assigns `name`, and over which score. The assignment must follow the
   comparison: `name` is bound before the region opens, so a binding-statement assignment proves
   nothing about a maximum. */
export function argmaxOf(region, name) {
  const assign = new RegExp(`\\b${name}\\s*=[^=]`, 'g');
  for (const score of ARGMAX_SCORES) {
    score.re.lastIndex = 0;
    for (let m = score.re.exec(region); m; m = score.re.exec(region)) {
      assign.lastIndex = m.index + m[0].length;
      if (assign.exec(region)) return { rule: score.rule, why: `a running maximum over \`${m[0].trim()}\` assigns the reference` };
    }
  }
  return null;
}

/* 🔴 A NAMED CALL IS A DECLARATION; AN ARGMAX LOOP IS A GUESS. Eight legs now bind the reference
   through `consensus-dissent-core.mjs#refpickOf(per, '<rule>')`, so the rule is written at the site
   and this scan reads it instead of inferring one from a comparison's shape. The call is located on
   the MASKED copy, so one inside a comment cannot win, and the rule literal is read from the SOURCE
   at the same offset, because the mask blanks string contents. A literal outside `PICK_RULES` reads
   `unknown` and keeps its own leg: a misspelt rule must never buy the pass a correct one would. */
export const NAMED_PICK_SRC = 'refpickOf';
export function namedPickOf(maskedStmt, textStmt) {
  const at = maskedStmt.indexOf(`${NAMED_PICK_SRC}(`);
  if (at < 0) return null;
  const m = /['"]([\w-]+)['"]/.exec(textStmt.slice(at));
  if (!m) return { rule: 'unknown', why: `\`${NAMED_PICK_SRC}\` names no rule literal this scan can read` };
  if (!PICK_RULES.includes(m[1])) return { rule: 'unknown', why: `\`${NAMED_PICK_SRC}\` names \`${m[1]}\`, which is not one of the ${PICK_RULES.length} rules this census knows` };
  return { rule: m[1], why: `the site names its rule in code as \`${m[1]}\`` };
}

/* Which rule chose the reference this call consumes. `region` is the text between the binding and
   the consumer — a bound the SOURCE draws, so it can neither overshoot into the next function nor
   stop short of the loop that assigns the index.

   🔴 IT FOLLOWS THE BINDING CHAIN, BECAUSE A GUARD REBINDS. `ppgdex-dsp.js` passes
   `harmonicOutlierRefIdx(refIdx, …)`, so the identifier the call consumes is bound AFTER the pick
   that chose it, and the pick sits outside its region. Widening the region to find it would be the
   fixed window this module refuses; following the guard's own argument reads the real chain. */
export function classifyPick(text, masked, call) {
  /* `read` is stated by the function that DID the reading, not by the row builder downstream: a
     caller reading one site must get the same answer the census writes into its table. Only the
     named branch overrides it. */
  return { read: 'inferred', ...readPick(text, masked, call) };
}

function readPick(text, masked, call) {
  const expr = argAt(text, masked, call.open, REF_ARG);
  if (expr === null) return { rule: 'unknown', expr: null, why: `the call carries no argument at position ${REF_ARG}` };
  if (/^\d+$/.test(expr)) return { rule: 'literal', expr, why: 'the reference is written as a constant' };
  if (!/^[A-Za-z_$][\w$]*$/.test(expr)) {
    const rule = SNR_PICK_RE.test(expr) ? 'snr-pick' : 'unknown';
    return { rule, expr, why: rule === 'snr-pick' ? 'the expression names the SNR pick inline' : 'the reference is an expression this scan does not read' };
  }
  let name = expr;
  let before = call.index;
  let guarded = false;
  let voterHeld = false;
  for (let hop = 0; hop < CHAIN_HOPS; hop++) {
    const at = bindingBefore(masked, name, before);
    if (at === null) return { rule: 'unknown', expr, why: `\`${name}\` is bound nowhere earlier in this file` };
    const region = masked.slice(at, before);
    const stmtEnd = region.indexOf('\n');
    const stmt = stmtEnd === -1 ? region : region.slice(0, stmtEnd);
    const hop3 = stmt.match(new RegExp(`${VOTER_SRC}\\s*\\(\\s*([A-Za-z_$][\\w$]*)`));
    if (hop3) {
      voterHeld = true;
      name = hop3[1];
      before = at;
      continue;
    }
    const hop2 = stmt.match(new RegExp(`${GUARD_SRC}\\s*\\(\\s*([A-Za-z_$][\\w$]*)`));
    if (hop2) {
      guarded = true;
      name = hop2[1];
      before = at;
      continue;
    }
    const tregion = text.slice(at, before);
    const named = namedPickOf(stmt, stmtEnd === -1 ? tregion : tregion.slice(0, stmtEnd));
    if (named) return { rule: named.rule, expr, read: 'named', why: named.why + (guarded ? ', then moved by the harmonic-outlier guard' : '') + (voterHeld ? ', then held to the beat vote' : '') };
    /* 🔴 A STAMP-CARRYING SITE DECLARES ITS RULE ONE HOP FURTHER BACK.
       `CONSENSUS-REFPICK-FOLLOWUPS-2026-11-06-BRIEF.md` §3 asks each leg to print the rule behind its
       feet, so a leg keeps the whole `refpickOf` return and reads `.idx` off it on the next line. The
       rule literal then sits in the statement before the binding this scan traced. Following a plain
       field read of another local binding reaches it. The field name is PINNED, so no other member
       read hops, and the hop carries no `guarded` flag: it moves no pick. */
    const hopStamp = stmt.match(/=\s*([A-Za-z_$][\w$]*)\.idx\s*;/);
    if (hopStamp) {
      name = hopStamp[1];
      before = at;
      continue;
    }
    const am = argmaxOf(region, name);
    if (am) return { rule: am.rule, expr, why: am.why + (guarded ? ', then moved by the harmonic-outlier guard' : '') + (voterHeld ? ', then held to the beat vote' : '') };
    if (SNR_PICK_RE.test(region))
      return {
        rule: voterHeld ? 'snr-pick-voter-held' : guarded ? 'snr-pick-guarded' : 'snr-pick',
        expr,
        why: voterHeld
          ? 'the SNR pick, held to the beat vote, so the reference names a channel that placed a cadence'
          : guarded
            ? 'the SNR pick, moved onto a coherent majority by the harmonic-outlier guard'
            : 'the channel with the best pulse-band SNR wins'
      };
    return { rule: 'unknown', expr, why: `\`${name}\` is bound at line ${lineAt(text, at)} by a rule this scan does not read` };
  }
  return { rule: 'unknown', expr, why: `the binding chain from \`${expr}\` is longer than ${CHAIN_HOPS} hops` };
}

function lineAt(text, index) {
  let n = 1;
  for (let i = 0; i < index && i < text.length; i++) if (text[i] === '\n') n++;
  return n;
}

/* Every census row marked against the table, plus the declared files no row answers for. An ORPHAN
   is not a row: it is a declaration whose caller was deleted or renamed, which is how a table
   outlives the code it describes. A rule this scan cannot name stays `unknown` and keeps its own
   leg in the verdict, because an undeclared unknown is two defects and not one. */
export function declarationAudit(rows, declared = DECLARED_PICKS) {
  const marked = rows.map((r) => {
    const want = Object.hasOwn(declared, r.in) ? declared[r.in] : null;
    const state = want === null ? 'undeclared' : want === r.rule ? 'declared' : 'diverged';
    return { ...r, declaredRule: want, declarationState: state };
  });
  const seen = new Set(rows.map((r) => r.in));
  return { rows: marked, orphans: Object.keys(declared).filter((f) => !seen.has(f)) };
}

export function censusRows(root) {
  const rows = [];
  for (const rel of scanFiles(root)) {
    const text = readFileSync(join(root, rel), 'utf8');
    if (!text.includes(CONSUMER)) continue;
    const masked = maskNonCode(text);
    for (const call of findCalls(text, CONSUMER)) {
      const p = classifyPick(text, masked, call);
      rows.push({ in: rel, line: call.line, callee: call.callee, ...p });
    }
  }
  return rows;
}

export function censusVerdictOf(rows, opts = {}) {
  /* `declared` steers the audit and is NEVER a verdict field, so it leaves `opts` here rather than
     reaching `makeVerdict` through the spread. */
  const { declared: table, ...rest } = opts;
  const { rows: marked, orphans } = declarationAudit(rows, table || DECLARED_PICKS);
  const unknown = marked.filter((r) => r.rule === 'unknown');
  const undeclared = marked.filter((r) => r.declarationState === 'undeclared');
  const diverged = marked.filter((r) => r.declarationState === 'diverged');
  const byRule = {};
  for (const r of PICK_RULES) {
    const n = marked.filter((x) => x.rule === r).length;
    if (n) byRule[r] = n;
  }
  const byRead = {};
  for (const s of READ_SOURCES) byRead[s] = marked.filter((x) => x.read === s).length;
  /* FOUR LEGS, ONE JOINED REASON. A reader who gets one clause per defect cannot tell which of the
     four reds the verdict, and the gate's own criterion names all four at once. */
  const clauses = [];
  if (unknown.length) clauses.push(`${unknown.length} call site(s) pick a reference by a rule this scan cannot name: ${unknown.map((r) => `${r.in}:${r.line} — ${r.why}`).join(' · ')}`);
  if (undeclared.length) clauses.push(`${undeclared.length} call site(s) carry no declared rule: ${undeclared.map((r) => `${r.in}:${r.line} reads ${r.rule}`).join(' · ')}`);
  if (diverged.length)
    clauses.push(
      `${diverged.length} call site(s) read a rule their declaration does not name: ${diverged.map((r) => `${r.in}:${r.line} reads ${r.rule} against a declared ${r.declaredRule}`).join(' · ')}`
    );
  if (orphans.length) clauses.push(`${orphans.length} declared file(s) carry no call site: ${orphans.join(' · ')}`);
  /* An orphan is a declared file the census answered for, so it is a row of the population. A census over no call site read nothing, and stays NOT_RUN. */
  const examined = marked.length === 0 ? 0 : marked.length + orphans.length;
  const status = marked.length === 0 ? 'NOT_RUN' : clauses.length ? 'FAIL' : 'PASS';
  return makeVerdict({
    gate: GATE,
    status,
    population: { checked: examined, eligible: examined, excluded: 0 },
    criterion: { name: 'consensus_calls_whose_pick_rule_is_unnamed_or_undeclared_plus_declared_files_with_no_call_site', threshold: 0, unit: 'call sites and declared files', direction: 'lte' },
    result:
      status === 'NOT_RUN'
        ? null
        : {
            byRule,
            byRead,
            mode: 'census',
            declared: { ok: marked.length - undeclared.length - diverged.length, undeclared: undeclared.length, diverged: diverged.length, orphans: orphans.length }
          },
    evidence: [TOOL, 'tools/consensus-polarity-wiring.mjs', ...new Set(marked.map((r) => r.in))],
    reason: status === 'NOT_RUN' ? `no file in the scanned trees calls \`${CONSUMER}\`, so no reference pick was read` : clauses.length ? clauses.join('; ') : null,
    tool: TOOL,
    ...rest
  });
}

/* ── the corpus measurement ──────────────────────────────────────────────────────────────────── */

/* The dissent shape is single-sourced in `consensus-dissent-core.mjs`, because nine PAT legs now
   print it beside their own numbers and a second copy of the vocabulary would be a second answer
   to one question. Re-exported here so this tool's own importers and its selftest keep reading it
   from the file that measures the corpus. */
export { dissentOf };

/* The two live rules, computed on one detection pass so the comparison is between RULES and not
   between runs. `first max wins` matches the `>` every caller writes. */
export function picksOf(peakCounts, snrs) {
  let pk = 0,
    best = -1;
  for (let i = 0; i < peakCounts.length; i++)
    if (peakCounts[i] > best) {
      best = peakCounts[i];
      pk = i;
    }
  let sn = 0,
    bestS = -Infinity;
  for (let i = 0; i < snrs.length; i++) {
    const s = snrs[i];
    if (s != null && Number.isFinite(s) && s > bestS) {
      bestS = s;
      sn = i;
    }
  }
  return { peakArgmax: pk, snrPick: sn };
}

/* THE POPULATION IS NOT RESTATED HERE. `populationVerdict` publishes the walked population and
   whether the tree moved under the run, as its own `corpus-population` object beside this one, so
   this verdict answers only the question it pre-stated. Two statements of one count is drift. */
/* The sidecar states present, each with its count. A state nothing hit is left out, so the tally
   cannot print four zeros and read like a clean sweep. */
export function tallyOf(nights) {
  const t = {};
  for (const st of RUNS_STATES) {
    const n = nights.filter((x) => x.validity === st).length;
    if (n) t[st] = n;
  }
  return Object.keys(t).length ? t : null;
}

export function corpusVerdictOf(nights, { unread = [], ...opts } = {}) {
  const read = nights.filter((n) => n.ok);
  const withDissent = read.filter((n) => n.dissenters.length > 0);
  const pkOnDissent = withDissent.filter((n) => n.dissenters.includes(n.peakArgmax));
  const snOnDissent = withDissent.filter((n) => n.dissenters.includes(n.snrPick));
  const hit = pkOnDissent.length + snOnDissent.length;
  /* Shrike 2624: a PASS over a walk that could not read an entry is a SHORTFALL. */
  const status = read.length === 0 ? 'NOT_RUN' : hit ? 'FAIL' : unread.length ? 'SHORTFALL' : 'PASS';
  return makeVerdict({
    gate: GATE,
    status,
    population: { checked: read.length, eligible: nights.length, excluded: nights.length - read.length },
    criterion: { name: 'nights_whose_reference_pick_lands_on_a_dissenting_channel', threshold: 0, unit: 'nights', direction: 'lte' },
    result:
      read.length === 0
        ? null
        : {
            mode: 'corpus',
            unreadEntries: unread.length,
            nightsUnanimous: read.filter((n) => n.shape === 'unanimous').length,
            nightsTied: read.filter((n) => n.shape === 'tie').length,
            nightsWithADissenter: withDissent.length,
            /* The two rules disagree on WHICH channel is the reference far more often than a
               dissenter exists, and that disagreement is the reason a figure measured on one rule
               cannot be quoted for a caller using the other. */
            nightsTheTwoRulesPickDifferentChannels: read.filter((n) => n.peakArgmax !== n.snrPick).length,
            peakArgmaxOnDissenter: pkOnDissent.length,
            snrPickOnDissenter: snOnDissent.length,
            /* The sidecar state of every file the run parsed, by name. A run that read no sidecar
               says so here rather than reporting a validity it never had. */
            validity: tallyOf(nights)
          },
    evidence: [TOOL, 'ppgdex-dsp.js'],
    reason:
      read.length === 0
        ? 'no readable Verity PPG file under the given root, so no pick was measured'
        : hit
          ? `the reference pick lands on a dissenting channel on ${pkOnDissent.length} night(s) under the peak-count rule and ${snOnDissent.length} night(s) under the SNR rule, of ${withDissent.length} night(s) carrying a dissenter`
          : unread.length
            ? `${unread.length} entr(ies) under the root could not be read, so the files they hold were never offered: ${unread.slice(0, 3).join(' · ')}`
            : null,
    tool: TOOL,
    ...opts
  });
}

/* ── io ──────────────────────────────────────────────────────────────────────────────────────── */

/* Shrike 2624: each entry has its own catch, and `unread` names each path that did not list or stat.
   Before, one catch held the whole loop, so one bad entry dropped every entry after it, and the run
   counted none of them. */
const whyOf = (e) =>
  String((e && e.message) || e)
    .split('\n')[0]
    .slice(0, 120);
export const walk = (d, o = [], unread = null) => {
  let names;
  try {
    names = readdirSync(d);
  } catch (e) {
    if (unread) unread.push(`${d}: ${whyOf(e)}`);
    return o;
  }
  for (const e of names) {
    const p = join(d, e);
    let st;
    try {
      st = statSync(p);
    } catch (err) {
      if (unread) unread.push(`${p}: ${whyOf(err)}`);
      continue;
    }
    if (st.isDirectory()) walk(p, o, unread);
    else o.push({ p, size: st.size });
  }
  return o;
};

/* 🔴 IT MUST NOT SWALLOW AN UNREADABLE ROOT. `walk` catches every error, so a root nobody can open
   returns `[]` and a snapshot over it would publish a MEASUREMENT of zero (§∅). The root's own
   readdir runs OUTSIDE that catch, so an unreadable root refuses instead. */
export function listVerityPpg(root) {
  readdirSync(root);
  return walk(root)
    .filter((f) => PPG_RE.test(f.p))
    .map((f) => relative(root, f.p));
}

function realm(files) {
  const sb = { console: { log() {}, warn() {}, error() {} }, setTimeout, clearTimeout, addEventListener() {}, removeEventListener() {} };
  sb.window = sb;
  sb.globalThis = sb;
  sb.self = sb;
  sb.document = {
    getElementById: () => null,
    querySelector: () => null,
    createElement: () => ({ style: {}, appendChild() {} }),
    head: { appendChild() {} },
    addEventListener() {},
    documentElement: { outerHTML: '' }
  };
  sb.navigator = { userAgent: 'v' };
  sb.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  const ctx = vm.createContext(sb);
  /* The rewrite is loaded HERE as well as in the CLI block, so a caller that never reaches the
     corpus path still gets a bound realm — the selftest's parity leg is one. `createRequire` keeps
     this synchronous, and the path is absolute for the reason the note above gives. */
  if (typeof classicify !== 'function') {
    const B = createRequire(import.meta.url)(join(ROOT, 'tools', 'build-core.js'));
    classicify = B.classicify || (B.default && B.default.classicify);
  }
  if (typeof classicify !== 'function') throw new Error('consensus-refpick-dissent: build-core.js carries no classicify, so no realm can load');
  for (const f of files) vm.runInContext(classicify(readFileSync(join(ROOT, f), 'utf8')), ctx, { filename: f });
  return sb;
}

/* The bundler's classic-script rewrite, loaded through the file's OWN checkout root rather than a
   relative specifier: a piped invocation sets `import.meta.url` to the working directory and a
   static relative import then resolves against the wrong tree. */
let classicify = null;

/* THE VALIDITY SIDECAR, IN FOUR STATES — AND AN ABSENT ONE IS NOT AN EMPTY ONE.
   `parsePPG` accepts the box's `…_PPGRUNS.txt` as `opts.runsText`, and the path rule is
   `runsSidecarPath` so no caller guesses a name. §∅: an EMPTY `runsText` reads as a stream with no
   blanking runs, which is the opposite of nobody having recorded whether there were any — so only a
   sidecar with content travels, and every other state travels as a NAME. The Polar Sensor Logger
   exports measured here carry no sidecar at all (`absent` ×54), which is a fact about the input and
   not a clean sweep. */
export function readRunsFor(streamPath) {
  const p = runsSidecarPath(streamPath, 'PPG');
  if (!p) return { state: 'unnamed', runsText: null };
  let t;
  try {
    t = readFileSync(p, 'utf8');
  } catch (e) {
    return { state: e && e.code === 'ENOENT' ? 'absent' : 'unreadable', runsText: null };
  }
  return t.trim() ? { state: 'read', runsText: t } : { state: 'empty', runsText: null };
}

export const RUNS_STATES = ['read', 'empty', 'absent', 'unreadable', 'unnamed'];

export function measureNight(P, file) {
  const out = { file, ok: false, nCh: 0, maj: 0, shape: null, validity: null, dissenters: [], peakArgmax: null, snrPick: null, why: null };
  const runs = readRunsFor(file);
  out.validity = runs.state;
  let rec;
  try {
    const text = readFileSync(file, 'utf8');
    rec = runs.runsText ? P.parsePPG(text, { runsText: runs.runsText }) : P.parsePPG(text);
  } catch (e) {
    out.why = `parse refused: ${e.message}`;
    return out;
  }
  if (!rec || !rec.ch || rec.ch.length === 0 || !(rec.fs > 0)) {
    out.why = 'no channel or no sample rate';
    return out;
  }
  const keepIdx = P.distinctChannelIdx(rec.ch);
  out.nCh = keepIdx.length;
  if (keepIdx.length < 2) {
    out.why = `${keepIdx.length} distinct channel(s) — a pick over one channel is not a pick`;
    return out;
  }
  /* ∅ EVERY FIGURE IS PRE-CORRECTION. No `applyConsensusPolarity` runs here, because after it the
     signs are unanimous by construction and the dissenter is gone. */
  const per = keepIdx.map((c) => P.detectChannel(rec.ch[c], rec.fs));
  const sel = P.pickChannel(rec);
  const vote = P.polarityVote(per, rec.fs);
  const { maj, dissenters, shape } = dissentOf(vote.signs, vote.maj);
  const peaks = per.map((pc) => (pc && pc.peaks ? pc.peaks.length : -1));
  const snrs = keepIdx.map((c) => (sel.scores && sel.scores[c] ? sel.scores[c].snr : null));
  const picks = picksOf(peaks, snrs);
  out.ok = true;
  out.maj = maj;
  out.shape = shape;
  out.dissenters = dissenters;
  out.peakArgmax = picks.peakArgmax;
  out.snrPick = picks.snrPick;
  out.peakCounts = peaks;
  return out;
}

/* ── selftest ────────────────────────────────────────────────────────────────────────────────── */

let ASSERTED = 0;
function ok(cond, what) {
  ASSERTED++;
  console.log(`${cond ? '  ✓' : '  ✗'} ${what}`);
  return cond ? 0 : 1;
}

function pickOf(src) {
  const masked = maskNonCode(src);
  const call = findCalls(src, CONSUMER)[0];
  return classifyPick(src, masked, call);
}

function selftest() {
  let fail = 0;
  const ARGMAX =
    'let refIdx = 0, best = -1;\nper.forEach(function (p, i) { if (p.peaks.length > best) { best = p.peaks.length; refIdx = i; } });\nconst cons = PPGDSP.consensusBeats(per, refIdx, rec.fs);\n';
  const SNR = 'const sel = P.pickChannel(rec0);\nconst refIdx = Math.max(0, keepIdx.indexOf(sel.idx));\nconst cons = P.consensusBeats(perChannel, refIdx, rec0.fs);\n';
  const GUARDED =
    'const sel = P.pickChannel(rec);\nconst refIdx = Math.max(0, keepIdx.indexOf(sel.idx));\nconst refIdxUsed = harmonicOutlierRefIdx(refIdx, _chRates, _chSnr);\nconst cons = consensusBeats(perChannel, refIdxUsed, rec.fs);\n';
  fail += ok(pickOf(ARGMAX).rule === 'peak-argmax', 'the peak-count argmax is named');
  fail += ok(pickOf(SNR).rule === 'snr-pick', 'the SNR pick is named');
  fail += ok(pickOf(GUARDED).rule === 'snr-pick-guarded', 'the guarded SNR pick is named apart from the bare one');
  /* The shipped shape since 2026-12-03: the voter guard rebinds, and the consumer reads `.idx` off
     its return, so the chain hops twice before it reaches the pick. */
  const VOTED =
    'const sel = P.pickChannel(rec);\nconst refIdx = Math.max(0, keepIdx.indexOf(sel.idx));\nconst refIdxSnr = harmonicOutlierRefIdx(refIdx, _chRates, _chSnr);\nconst _voted = voterRefIdx(refIdxSnr, perChannel, rec.fs, _chSnr);\nconst refIdxUsed = _voted.idx;\nconst cons = consensusBeats(perChannel, refIdxUsed, rec.fs);\n';
  fail += ok(pickOf(VOTED).rule === 'snr-pick-voter-held', 'the voter-held pick is named apart from the guarded one');
  fail += ok(/beat vote/.test(pickOf(VOTED).why), 'the voter-held reason names the vote that holds the rank');
  /* CONTROL · the voter flag is not a window. The guarded fixture names the same guard and the same
     consumer, and it carries no voter call, so it keeps the guarded rule. */
  fail += ok(pickOf(GUARDED + VOTED).rule === 'snr-pick-guarded', 'CONTROL · a voter call AFTER the consumer does not reach back to it');
  fail += ok(pickOf('const cons = consensusBeats(per, 0, rec.fs);\n').rule === 'literal', 'a constant reference reads as a literal');
  fail += ok(pickOf('const cons = consensusBeats(per, ri, rec.fs);\n').rule === 'unknown', 'an unbound identifier reads unknown, never a guess');
  /* CONTROL · THE BOUND IS THE BINDING, NOT A WINDOW. The argmax loop below belongs to the FIRST
     call; a scan bounded by characters rather than by the binding would carry it into the second. */
  const TWO = ARGMAX + '\nlet ri2 = pickFromSomewhereElse();\nconst cons2 = PPGDSP.consensusBeats(per2, ri2, rec.fs);\n';
  const masked = maskNonCode(TWO);
  const calls = findCalls(TWO, CONSUMER);
  fail += ok(calls.length === 2, 'both call sites are found');
  fail += ok(classifyPick(TWO, masked, calls[0]).rule === 'peak-argmax', 'CONTROL · the first call keeps its own rule');
  fail += ok(classifyPick(TWO, masked, calls[1]).rule === 'unknown', "CONTROL · the second call does not inherit the first's loop");
  /* A STRING IS NOT A BINDING. */
  const STR = 'const s = "const refIdx = 0; p.peaks.length > best";\nconst cons = consensusBeats(per, refIdx, rec.fs);\n';
  fail += ok(pickOf(STR).rule === 'unknown', 'a binding written inside a string does not name a rule');
  /* The dissent rule, both ways. */
  fail += ok(dissentOf([1, 1, -1]).dissenters.join() === '2', 'the lone negative channel is the dissenter');
  fail += ok(dissentOf([1, 1, 1]).maj === 0, 'a unanimous record has no majority and no dissenter');
  fail += ok(dissentOf([1, -1]).maj === 0, 'a two-channel tie names no dissenter');
  fail += ok(dissentOf([1, 1, 1]).shape === 'unanimous', 'agreement reads unanimous');
  fail += ok(
    dissentOf([1, 1, -1, -1], 1).shape === 'majority' && dissentOf([1, 1, -1, -1], 1).dissenters.join() === '2,3',
    'two voters against two that have no vote: the majority of the pass names the dissenters'
  );
  fail += ok(dissentOf([1, 1, -1, -1, -1], 1).dissenters.join() === '2,3,4', 'the majority of the pass wins over a larger count of signs with no vote');
  fail += ok(dissentOf([1, 1, -1, -1], 0).shape === 'tie', 'CONTROL · a majority of 0 leaves a tie a tie');
  fail += ok(dissentStampOf([1, 1, -1, -1], 2, 1).shape === 'majority', 'the stamp passes the majority on');
  fail += ok(dissentOf([1, -1]).shape === 'tie', 'a tie is its own shape, never agreement');
  fail += ok(dissentOf([null, null]).shape === 'unsigned', 'a record whose channels carry no sign reads unsigned');
  fail += ok(dissentOf([1]).shape === 'alone', 'one channel has nobody to agree with, so it is never unanimous');
  fail += ok(signsOf([{ sign: -1 }, null]).join() === '-1,', 'a channel the detector could not orient stays null, never a sign');
  /* The stamp and the pooled tally every PAT leg prints beside its own figures. ∅ The classes a reader could confuse are
     what these pin: a tie is not agreement, and a stream nobody read is not a unanimous one. */
  fail += ok(dissentStampOf([1, 1, -1], 1).corrected === 1 && dissentStampOf([1, 1, -1], 1).shape === 'majority', 'a stamp carries the shape and the channels re-detected');
  fail += ok(dissentStampOf([1, 1, 1], undefined).corrected === null, 'a stamp made with no count reads null, never a zero it did not measure');
  /* Shrike 779 F1 and S1: the printed line keeps what the stamp keeps. */
  fail += ok(/re-detection not reported/.test(dissentStampLine(dissentStampOf([1, 1, -1]))), 'a stamp with no count prints as unreported, never as nothing re-detected');
  fail += ok(/nothing re-detected/.test(dissentStampLine(dissentStampOf([1, 1, 1], 0))), 'CONTROL · a pass that ran and moved nothing prints nothing re-detected');
  fail += ok(/unanimous · 2 of 3 channel\(s\) signed/.test(dissentStampLine(dissentStampOf([1, 1, null], 0))), 'a shape over 2 signed channels of 3 names both counts');
  fail += ok(!/signed/.test(dissentStampLine(dissentStampOf([1, 1, 1], 0))), 'CONTROL · a fully signed set adds no count');
  const tal = dissentTally([dissentStampOf([1, 1, -1], 1), dissentStampOf([1, -1], 0), null]);
  fail += ok(tal.streams === 2 && tal.unread === 1 && tal.unanimous === 0 && tal.tie === 1, 'an unread stream never pads an agreeing class');
  fail += ok(tal.corrected === 1 && tal.channels === 1, 'the tally counts corrected STREAMS and re-detected CHANNELS apart');
  fail += ok(/a tie is not agreement/.test(dissentTallyLine([])), 'the printed line names the tie class even when it is empty');
  /* Shrike 2199 A5: the pooled line keeps an unreported count apart from a measured zero. */
  fail += ok(/no corrected count reported on any of 1 scored/.test(dissentTallyLine([dissentStampOf([1, 1, -1])])), 'a pooled line over streams with no count never prints 0 corrected');
  fail += ok(
    /1 of 1 reporting stream\(s\) corrected .* 1 of 2 scored stream\(s\) report no corrected count/.test(dissentTallyLine([dissentStampOf([1, 1, -1], 1), dissentStampOf([1, 1, -1])])),
    'a mixed pool names the reporting streams and the unreported ones'
  );
  fail += ok(/0 of 1 scored stream\(s\) corrected/.test(dissentTallyLine([dissentStampOf([1, 1, 1], 0)])), 'CONTROL · a measured zero still prints as zero');
  /* 🔴 THE FIXED VOCABULARY IS THE GUARD (Tern batch 19, C4). `dissentTally` increments `t[s.shape]`
     only behind `Object.hasOwn`, so a shape nobody declared cannot join the tally. Without the guard
     the tally grows a key whose value is `NaN`, which JSON then publishes as `null` — a §∅ absence
     the run never measured — while `streams` reads the same. Every stamp from `dissentStampOf`
     carries a declared shape, so only a hand-written stamp reaches this line. */
  const VOCAB = 'streams,corrected,channels,majority,unanimous,tie,unsigned,alone,unread';
  const utal = dissentTally([{ shape: 'not-a-shape' }]);
  fail += ok(Object.keys(utal).join() === VOCAB, 'an undeclared shape writes no new key into the dissent tally');
  fail += ok(utal.streams === 1 && Object.values(utal).every(Number.isFinite), 'the undeclared shape still counts as a stream, and no counter reads NaN');
  /* The picks, including the finiteness trap `null > -Infinity`. */
  fail += ok(picksOf([10, 30, 20], [1, 2, 3]).peakArgmax === 1, 'the most peaks wins the peak rule');
  fail += ok(picksOf([10, 30, 20], [1, 2, 3]).snrPick === 2, 'the best SNR wins the SNR rule');
  fail += ok(picksOf([10, 10, 10], [null, null, null]).snrPick === 0, 'an unscored channel never wins the SNR pick');
  fail += ok(picksOf([5, 5, 5], [0, 0, 0]).peakArgmax === 0, 'a tie keeps the first channel, as every caller writes it');
  /* The verdicts refuse to pass over nothing. */
  fail += ok(readRunsFor('/nope/x_PPG.txt').state === 'absent' && readRunsFor('/nope/x_PPG.txt').runsText === null, 'an absent sidecar arrives as a NAME, never as empty text');
  fail += ok(readRunsFor('/nope/not-a-stream.csv').state === 'unnamed', 'a path the rule cannot name reaches no disk');
  fail += ok(tallyOf([{ validity: 'absent' }, { validity: 'absent' }]).absent === 2, 'the sidecar tally counts the state it saw');
  fail += ok(tallyOf([{ validity: null }]) === null, 'a tally of nothing is null, never four zeros reading as a clean sweep');
  fail += ok(censusVerdictOf([]).status === 'NOT_RUN', 'a census over no call site examined nothing');
  fail += ok(corpusVerdictOf([]).status === 'NOT_RUN', 'a corpus run over no night examined nothing');
  const hit = corpusVerdictOf([{ ok: true, shape: 'majority', dissenters: [2], peakArgmax: 2, snrPick: 0 }]);
  fail += ok(hit.status === 'FAIL' && hit.result.peakArgmaxOnDissenter === 1 && hit.result.snrPickOnDissenter === 0, 'a pick on the dissenter reads FAIL and names which rule landed there');
  const split = corpusVerdictOf([{ ok: true, shape: 'unanimous', dissenters: [], peakArgmax: 2, snrPick: 1 }]);
  fail += ok(split.status === 'PASS' && split.result.nightsTheTwoRulesPickDifferentChannels === 1, 'the two rules disagreeing on a clean night is counted, not a failure');
  const clean = corpusVerdictOf([{ ok: true, shape: 'majority', dissenters: [2], peakArgmax: 0, snrPick: 0 }]);
  fail += ok(clean.status === 'PASS' && clean.result.nightsWithADissenter === 1, 'a dissenting night whose pick lands elsewhere still counts as a night with a dissenter');
  /* The declaration, four states and one control. A row is written here rather than scanned, so a
     state reds on its own shape and not on whatever the tree happens to hold. */
  const ROW = (file, rule) => ({ in: file, line: 7, callee: CONSUMER, rule, read: 'inferred', expr: 'refIdx', why: 'selftest' });
  const T = { 'a.mjs': 'peak-argmax', 'b.mjs': 'snr-pick' };
  const agree = declarationAudit([ROW('a.mjs', 'peak-argmax')], T);
  fail += ok(agree.rows[0].declarationState === 'declared' && agree.orphans.join() === 'b.mjs', 'a site reading its declared rule reads declared, and the unanswered entry reads orphan');
  fail += ok(declarationAudit([ROW('c.mjs', 'snr-pick')], T).rows[0].declarationState === 'undeclared', 'a site the table does not name reads undeclared, never declared by default');
  fail += ok(declarationAudit([ROW('a.mjs', 'snr-pick')], T).rows[0].declarationState === 'diverged', 'a site reading another rule than its declaration reads diverged');
  const bothSites = [ROW('a.mjs', 'peak-argmax'), ROW('b.mjs', 'snr-pick')];
  const clean2 = censusVerdictOf(bothSites, { declared: T });
  fail += ok(clean2.status === 'PASS' && clean2.result.declared.ok === 2 && clean2.result.declared.orphans === 0, 'every site reading its declared rule passes the census');
  fail += ok(clean2.declared === undefined, 'CONTROL · the test table steers the audit and never reaches the verdict object');
  const undec = censusVerdictOf([...bothSites, ROW('c.mjs', 'snr-pick')], { declared: T });
  fail += ok(undec.status === 'FAIL' && undec.reason.includes('carry no declared rule') && undec.reason.includes('c.mjs:7'), 'a new undeclared call site reds the census and the reason names it');
  const div = censusVerdictOf([ROW('a.mjs', 'variance-argmax'), ROW('b.mjs', 'snr-pick')], { declared: T });
  fail += ok(div.status === 'FAIL' && div.reason.includes('against a declared peak-argmax'), 'a changed rule reds the census and the reason names both rules');
  const orph = censusVerdictOf([ROW('a.mjs', 'peak-argmax')], { declared: T });
  fail += ok(orph.status === 'FAIL' && orph.reason.includes('carry no call site'), 'a declared file whose call site is gone reds the census');
  fail += ok(
    orph.population.checked === 2 && orph.population.eligible === 2 && /declared_files_with_no_call_site/.test(orph.criterion.name),
    'the orphan leg is in the population and in the criterion'
  );
  fail += ok(censusVerdictOf([ROW('a.mjs', 'unknown')], { declared: { 'a.mjs': 'unknown' } }).status === 'FAIL', 'declaring a rule `unknown` never buys a pass: an unnamed pick keeps its own leg');
  /* ── the rule NAMED at the site, and the loop it replaced ──────────────────────────────────────
     The parity leg is the whole licence for the conversion: eight published legs derive every foot
     on this pick, so the helper has to agree with the loop on ties and on an empty score too. */
  const OLD_LOOP = (per) => {
    let refIdx = 0,
      best = -1;
    per.forEach((p, i) => {
      if (p.peaks.length > best) {
        best = p.peaks.length;
        refIdx = i;
      }
    });
    return refIdx;
  };
  const PER = (...counts) => counts.map((n) => ({ peaks: new Array(n).fill(0) }));
  const PARITY = [[3, 1, 2], [0, 0, 0], [5, 5, 1], [1], [0, 7], [2, 7, 7], [9, 9, 9, 1]];
  fail += ok(
    PARITY.every((c) => refpickOf(PER(...c), 'peak-argmax').idx === OLD_LOOP(PER(...c))),
    `the named helper reproduces the loop it replaced on all ${PARITY.length} cases, ties included`
  );
  fail += ok(refpickOf(PER(5, 5, 1), 'peak-argmax').ties === 1 && refpickOf(PER(3, 1, 2), 'peak-argmax').ties === 0, 'a tie is COUNTED, so a leg can say its reference was arbitrary among equals');
  fail += ok(refpickOf([], 'peak-argmax').idx === null && refpickOf([], 'peak-argmax').score === null, '∅ a set with no readable score has no argmax: the pick is null, never channel 0');
  fail += ok(refpickOf([{}, { peaks: [0] }], 'peak-argmax').idx === 1, 'a channel carrying no peaks array is skipped rather than scored as a zero it never measured');
  let refused = false;
  try {
    refpickOf(PER(1), 'snr-pick');
  } catch {
    refused = true;
  }
  fail += ok(refused, 'the helper implements ONE rule and refuses a name it does not implement, so no caller gets a pick it did not ask for');
  const NAMED = "const refIdx = refpickOf(per, 'peak-argmax').idx;\nconst cons = PPGDSP.consensusBeats(per, refIdx, rec.fs);\n";
  fail += ok(pickOf(NAMED).rule === 'peak-argmax' && pickOf(NAMED).read === 'named', 'a converted site classifies by the rule it names, and the row records that the scan read a declaration');
  fail += ok(pickOf(ARGMAX).read === 'inferred', 'CONTROL · an argmax loop is still read, and still reads as inferred');
  fail += ok(
    namedPickOf('const r = pickFromSomewhereElse(per);', 'const r = pickFromSomewhereElse(per);') === null,
    'a statement naming no rule falls through to the inference rather than answering for it'
  );
  fail += ok(
    namedPickOf("const r = refpickOf(per, 'peek-argmax').idx;", "const r = refpickOf(per, 'peek-argmax').idx;").rule === 'unknown',
    'a misspelt rule name buys no pass: it is unknown and keeps its own leg'
  );
  fail += ok(namedPickOf('const r = refpickOf(per).idx;', 'const r = refpickOf(per).idx;').rule === 'unknown', 'a named call carrying no rule literal reads unknown, never the rule a reader assumed');
  const CMT = "/* refpickOf(per, 'snr-pick') */\nconst refIdx = 0;\n";
  fail += ok(namedPickOf(maskNonCode(CMT), CMT) === null, 'a call written inside a comment names nothing, because the call is located on the masked copy');
  /* 🔴 THE STAMP-CARRYING SHAPE IS THE ONE EVERY CONVERTED LEG NOW WRITES, so this scan has to read
     it. `CONSENSUS-REFPICK-FOLLOWUPS-2026-11-06-BRIEF.md` §3 asks each leg to print the rule behind
     its feet, and that costs one statement between the pick and the consumer. */
  const STAMPED = "const refpick = refpickOf(per, 'peak-argmax');\nconst refIdx = refpick.idx;\nconst cons = PPGDSP.consensusBeats(per, refIdx, rec.fs);\n";
  fail += ok(pickOf(STAMPED).rule === 'peak-argmax' && pickOf(STAMPED).read === 'named', 'a leg that keeps the whole pick stamp still reads NAMED, one hop further back');
  const OTHERFIELD = "const refpick = refpickOf(per, 'peak-argmax');\nconst refIdx = refpick.score;\nconst cons = PPGDSP.consensusBeats(per, refIdx, rec.fs);\n";
  fail += ok(pickOf(OTHERFIELD).rule === 'unknown', 'CONTROL · the hop is pinned to `.idx`, so a read of another field buys no rule');
  /* The two printers §3 asks for. ∅ Three reads, three wordings: a stamp nobody built, a rule that
     picked nothing, and a pick made among equals never borrow each other's words. */
  const PICKED = refpickOf(PER(3, 9, 1), 'peak-argmax');
  fail += ok(/channel 1 of 3 under peak-argmax/.test(refpickStampLine(PICKED)), 'the printed stamp names the channel, the channel count and the rule');
  fail += ok(
    /arbitrary among 2 equals/.test(refpickStampLine(refpickOf(PER(5, 5, 1), 'peak-argmax'))),
    'a tie prints as arbitrary among equals, so a reader sees a reference nothing chose on evidence'
  );
  fail += ok(/no channel of 0 carried a readable score/.test(refpickStampLine(refpickOf([], 'peak-argmax'))), '∅ a set with no readable score prints that, never a channel the rule did not pick');
  fail += ok(refpickStampLine(null) === '  reference pick: not read', '∅ a stamp the run never built prints `not read`, never a pick');
  /* THE TWO GUARDED CLAUSES ARE ADDITIVE. A leg still on `peak-argmax` must print the line it
     printed before the guarded rule existed, so the first assertion pins the WHOLE string. */
  fail += ok(refpickStampLine(PICKED) === '  reference pick: channel 1 of 3 under peak-argmax (score 9)', 'an argmax stamp prints no guard clause, so an unconverted leg keeps its line byte for byte');
  fail += ok(
    / moved off channel 2 by the harmonic guard$/.test(refpickStampLine({ rule: 'snr-pick-guarded', idx: 0, score: 3, ties: 0, channels: 3, snrIdx: 2, movedByGuard: true, scored: true })),
    'a guarded stamp names the channel the harmonic guard moved the reference off'
  );
  fail += ok(
    /, on a channel set no window scored$/.test(refpickStampLine({ rule: 'snr-pick-guarded', idx: 0, score: 0, ties: 0, channels: 3, snrIdx: 0, movedByGuard: false, scored: false })),
    '∅ a guarded stamp over a channel set no window scored says so beside the pick'
  );
  const ptal = refpickTally([PICKED, refpickOf([], 'peak-argmax'), null]);
  fail += ok(ptal.streams === 2 && ptal.picked === 1 && ptal.unscored === 1 && ptal.unread === 1, 'an unread stream never pads a rule nothing picked it under');
  fail += ok(ptal.byRule['peak-argmax'] === 2, 'the rule tally counts every stream the rule ran on, scored or not');
  fail += ok(/no readable score/.test(refpickTallyLine([])), 'the pooled line names the unscored class even when it is empty');
  /* 🔴 CHANNEL ZERO IS A PICK, NOT AN ABSENCE (Tern batch 19, C5). `refpickTally` reads `s.idx == null`
     because channel 0 is falsy and is the FIRST channel every caller writes. A truthiness test files
     that pick under `unscored`, and `refpickTallyLine` then prints it as "1 with no readable score"
     over a stream the rule did score. The `PICKED` stamp above carries a non-zero index, so this is
     the one leg that separates the two tests. */
  const ztal = refpickTally([{ rule: 'peak-argmax', idx: 0, ties: 0 }]);
  fail += ok(ztal.picked === 1 && ztal.unscored === 0, 'a pick on channel 0 counts as picked, never as no readable score');
  fail += ok(
    declarationAudit([{ ...ROW('a.mjs', 'snr-pick'), read: 'named' }], T).rows[0].declarationState === 'diverged',
    'naming a rule in code never overrides the table: a named site that disagrees with it still diverges'
  );
  /* 🔴 THE LIVE TREE IS THE POINT. The table above freezes the divergence the row measured, so this
     assertion is what a new call site or a changed rule reds. The remedy is an entry in
     `DECLARED_PICKS`, written by whoever moved the pick. */
  const live = censusVerdictOf(censusRows(ROOT));
  fail += ok(live.status === 'PASS', `the live tree matches the declared table${live.status === 'PASS' ? '' : ` — ${live.reason}`}`);
  fail += ok(live.result !== null && live.result.declared.ok === live.population.checked, `every one of the ${live.population.checked} live call site(s) reads its declared rule`);
  fail += ok(
    live.result.byRead.named + live.result.byRead.inferred === live.population.checked,
    `the read counts answer for every examined site — ${live.result.byRead.named} named, ${live.result.byRead.inferred} inferred of ${live.population.checked}`
  );
  /* 🔴 THE THREE TOTALS ABOVE SURVIVE A SWAP. `named + inferred === checked` still holds when a
     converted leg reverts to an inline loop and another site reads `named` in its place, because a sum
     cannot see which file moved. Measured on this branch: reverting `pat-finger-coupler.mjs` to its
     old argmax loop left all three totals green at 7 named and 6 inferred of 13.

     So the three legs below judge the SET. `INFERRED_SITES` names every site that cannot delegate, so
     the complement of the declared table is the set that must call `refpickOf`. The first leg holds
     the excuses to the table, the second holds the live source to the complement, and the third holds
     the scan's own read to the same set. The source text is read on the masked copy, so a call written
     in a comment or a string names nothing. The core and this census are excluded by name, because
     they define and test the helper rather than delegating to it. */
  const EXPECTED_NAMED = Object.keys(DECLARED_PICKS)
    .filter((f) => !(f in INFERRED_SITES))
    .sort();
  const staleExcuses = Object.keys(INFERRED_SITES).filter((f) => !(f in DECLARED_PICKS));
  const CONVERTED = scanFiles(ROOT)
    .filter((rel) => rel !== 'tools/consensus-dissent-core.mjs' && rel !== 'tools/consensus-refpick-dissent.mjs')
    .filter((rel) => maskNonCode(readFileSync(join(ROOT, rel), 'utf8')).includes('refpickOf('))
    .sort();
  const namedFiles = [
    ...new Set(
      censusRows(ROOT)
        .filter((r) => r.read === 'named')
        .map((r) => r.in)
    )
  ].sort();
  fail += ok(
    staleExcuses.length === 0 && Object.keys(INFERRED_SITES).length > 0,
    `every one of the ${Object.keys(INFERRED_SITES).length} excused site(s) is a declared call site — ${staleExcuses.length} stale`
  );
  fail += ok(
    CONVERTED.join('|') === EXPECTED_NAMED.join('|'),
    `the live source delegates at exactly the ${EXPECTED_NAMED.length} unexcused site(s) — calling refpickOf: ${CONVERTED.join(', ') || '(none)'}`
  );
  fail += ok(namedFiles.join('|') === EXPECTED_NAMED.join('|'), `the scan reads NAMED at exactly those ${EXPECTED_NAMED.length} site(s) — read named: ${namedFiles.join(', ') || '(none)'}`);
  fail += ok(DECLARED_PICKS['ppgdex-dsp.js'] === SHIPPED_RULE, 'the shipped path is the one site declared by the shipped rule, under its own name');
  /* ── THE PARITY LEG for `refpickOf`'s second rule (brief §3, fourth box) ─────────────────────────

     🔴 A DELEGATION IS ONLY HONEST IF SOMETHING HOLDS IT TO THE SHIPPED LINES. `refpickOf(per,
     'snr-pick-guarded', …)` calls the shipped `pickChannel` and `harmonicOutlierRefIdx` rather than
     carrying a copy of either, so the thing that can rot is the plumbing between them: the guard's
     two input arrays. `analyze` builds them from the detected peak counts and the pick's own score
     table, and this leg holds the helper against those same three lines of `analyze` on a record the
     shipped detector really ran on. A stub guard then captures the arrays, because an equal OUTPUT
     can hide two wrong INPUTS that happen to agree.

     ∅ The arrays carry `null` rates and a `0` SNR pad, so they are compared element by element with
     `String`. `JSON.stringify` renders a non-finite number as `null` and would read two different
     arrays as one. */
  const PP = realm(['clock.js', 'kernel-constants.js', 'metric-registry.js', 'ppgdex-registry.js', 'ppgdex-morph.js', 'ppgdex-dsp.js']).PPGDSP;
  const synthCh = (fs, sec, bpm, amp, noise) => {
    const n = Math.round(fs * sec);
    const out = new Float32Array(n);
    let seed = 7;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff - 0.5;
    };
    for (let i = 0; i < n; i++) {
      const t = i / fs;
      out[i] = amp * Math.sin(2 * Math.PI * (bpm / 60) * t) + noise * rnd();
    }
    return out;
  };
  const FS = 55;
  const SEC = 120;
  const recS = { fs: FS, durSec: SEC, n: Math.round(FS * SEC), ch: [synthCh(FS, SEC, 60, 1, 0.9), synthCh(FS, SEC, 60, 1, 0.4), synthCh(FS, SEC, 60, 1, 0.05)] };
  const perS = recS.ch.map((c) => PP.detectChannel(c, recS.fs));
  const selS = PP.pickChannel(recS);
  /* `analyze`'s own first three lines, with the dedupe remap reduced to the identity it takes on a
     record whose channels are distinct — the case this leg builds, and the case every ported leg runs.
     `analyze` carries a FOURTH line since 2026-12-03, the `voterRefIdx` guard, and `refpickOf` carries
     no voter step. So this block measures the delegate against the GUARDED pick, and the legs below
     measure where the shipped rule parts from it. */
  const ratesS = perS.map((pc) => (pc && pc.peaks && pc.peaks.length > 10 && recS.durSec > 0 ? (pc.peaks.length / recS.durSec) * 60 : null));
  const snrS = recS.ch.map((_, c) => (selS.scores && selS.scores[c] ? selS.scores[c].snr : 0));
  const refIdxUsedS = PP.harmonicOutlierRefIdx(selS.idx, ratesS, snrS);
  const shipped = { pickChannel: PP.pickChannel, harmonicOutlierRefIdx: PP.harmonicOutlierRefIdx, rec: recS };
  const sameArr = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => String(v) === String(b[i]));
  const got = refpickOf(perS, GUARDED_RULE, shipped);
  fail += ok(got.rule === GUARDED_RULE && got.idx === refIdxUsedS, `the delegated pick is the guarded pick — ${got.idx} against ${refIdxUsedS}`);
  fail += ok(got.snrIdx === selS.idx, 'the SNR pick travels beside the guarded one, so a leg can report that the guard moved it');
  fail += ok(got.scored === !!selS.scored && got.channels === perS.length, 'the record-level score flag and the channel count come from the shipped pick');
  fail += ok(got.score !== null && Number.isFinite(got.score), 'a scored channel reports its own SNR as the score');
  /* ── the shipped rule against the delegate ─────────────────────────────────────────────────── */
  /* The voter guard is INERT on a record whose channels all place a cadence, which is why the parity
     leg above still holds on this record. The legs after it build the record where the two part. */
  const inertV = PP.voterRefIdx(refIdxUsedS, perS, recS.fs, snrS);
  fail += ok(inertV.idx === refIdxUsedS && inertV.reason === null, 'the voter guard moves nothing and names no reason where every channel placed a cadence');
  const stuckCh = new Float32Array(Math.round(FS * SEC)).fill(512);
  const recV = { fs: FS, durSec: SEC, n: Math.round(FS * SEC), ch: [stuckCh, synthCh(FS, SEC, 60, 800, 400), synthCh(FS, SEC, 60, 800, 400)] };
  const perV = recV.ch.map((c) => PP.detectChannel(c, recV.fs));
  /* The rank is PASSED, not measured, so this leg tests the guard and not the scorer: column 0 tops
     the rank by construction, and its own detector placed nothing. */
  const votedV = PP.voterRefIdx(0, perV, recV.fs, [9, 1, 1]);
  fail += ok(votedV.idx !== 0 && /placed no plausible cadence/.test(votedV.reason || ''), `MEASURED · the voter guard refuses a stuck column that tops the rank, and says why — ch${votedV.idx}`);
  const delegatedV = refpickOf(perV, GUARDED_RULE, { ...shipped, rec: recV, harmonicOutlierRefIdx: () => 0 });
  fail += ok(delegatedV.idx === 0, 'MEASURED · the delegate carries no voter step, so it keeps the column the rank handed it');
  fail += ok(delegatedV.idx !== votedV.idx, 'MEASURED · the two rules name different references on this record, which is why they carry different names');
  let seenRates = null;
  let seenSnr = null;
  const spy = refpickOf(perS, GUARDED_RULE, {
    ...shipped,
    harmonicOutlierRefIdx: (ri, rates, snr) => {
      seenRates = rates;
      seenSnr = snr;
      return ri;
    }
  });
  fail += ok(sameArr(seenRates, ratesS), 'the guard reads the rate array `analyze` builds, element for element');
  fail += ok(sameArr(seenSnr, snrS), 'the guard reads the SNR array `analyze` builds, pad for pad');
  fail += ok(spy.idx === selS.idx && spy.movedByGuard === false, 'a guard that keeps the pick reports no move');
  const moved = refpickOf(perS, GUARDED_RULE, { ...shipped, harmonicOutlierRefIdx: () => (selS.idx === 0 ? 1 : 0) });
  fail += ok(moved.idx !== selS.idx && moved.movedByGuard === true, 'a guard that moves the pick is reported as a move, never folded into the SNR pick');
  /* ∅ A RECORD NOTHING SCORED. Every sample below is absent, so `channelSNR` scores no window and
     returns `snr: null` — its own §∅ branch. `analyze` still derives its feet on channel 0, so this
     helper reports that index and says `scored: false` beside it. The absence travels out of band,
     and a leg annotates it rather than refusing where the node does not. */
  const recNull = { fs: FS, durSec: SEC, n: 64, ch: [new Float32Array(64).fill(Number.NaN)] };
  const perNull = recNull.ch.map((c) => PP.detectChannel(c, recNull.fs));
  const unscored = refpickOf(perNull, GUARDED_RULE, { pickChannel: PP.pickChannel, harmonicOutlierRefIdx: PP.harmonicOutlierRefIdx, rec: recNull });
  fail += ok(unscored.scored === false && unscored.score === null, 'a record no channel scored reports score null and scored false, never a zero');
  fail += ok(unscored.idx === 0, 'the index stays the real position `analyze` derives feet on, so a leg still measures the node');
  /* ↻ RE-AIMED 2026-11-29 (TOP30 #26). This used to assert that an ALL-ZERO channel is SCORED, at
     `snr: 0` — the reading `ns = std(noise) || 1e-6` produced, where 0/0 came out as a floor-divided
     zero. The note said a later change would red here, and this is that change: `snrOfSlice` answers
     null for an undefined ratio, so a dark, disconnected or unpopulated LED now scores no window at
     all. The flag still answers for the scorer and never for the signal, which stays
     `ppgdex-dsp.js`'s own question. A constant stream carries no pulse, and the helper now says the
     scorer measured nothing rather than reporting a zero it never measured. */
  const recZero = { fs: FS, durSec: SEC, n: 64, ch: [new Float32Array(64)] };
  const zero = refpickOf(
    recZero.ch.map((c) => PP.detectChannel(c, recZero.fs)),
    GUARDED_RULE,
    { pickChannel: PP.pickChannel, harmonicOutlierRefIdx: PP.harmonicOutlierRefIdx, rec: recZero }
  );
  fail += ok(zero.scored === false && zero.score === null, 'MEASURED · the shipped pick scores no window on an all-zero channel, and this helper reports that absence rather than a floored zero');
  /* 🔴 THE REFUSALS. Each one would otherwise let a leg declare the shipped rule and run another. */
  const throws = (fn) => {
    try {
      fn();
      return false;
    } catch (e) {
      return e instanceof TypeError;
    }
  };
  fail += ok(
    throws(() => refpickOf(perS, GUARDED_RULE)),
    'the shipped rule with no injected functions refuses, never falls back to the peak rule'
  );
  fail += ok(
    throws(() => refpickOf(perS, GUARDED_RULE, { pickChannel: PP.pickChannel, harmonicOutlierRefIdx: PP.harmonicOutlierRefIdx })),
    'the shipped rule with no record refuses'
  );
  fail += ok(
    throws(() => refpickOf(perS.slice(0, 2), GUARDED_RULE, shipped)),
    'a perChannel in another index space than rec.ch refuses, because the pick would land on the wrong channel'
  );
  fail += ok(
    throws(() => refpickOf(perS, GUARDED_RULE, { ...shipped, keepIdx: [0, 1, 2] })),
    'a deduping caller that passes no remapped refIdx refuses'
  );
  fail += ok(
    throws(() => refpickOf(perS, 'snr-pick', shipped)),
    'the bare SNR pick is still not a rule this helper implements'
  );
  /* CONTROL · the peak rule is untouched by the second rule, and it ignores the options. */
  const ctl = refpickOf(perS, 'peak-argmax', shipped);
  fail += ok(ctl.rule === 'peak-argmax' && ctl.score === perS[ctl.idx].peaks.length, 'CONTROL · the peak rule still counts peaks and ignores the shipped options');
  /* Shrike 2624: a bad entry is named, and the entries after it are still walked. */
  const wd = mkdtempSync(join(tmpdir(), 'refpick-walk-'));
  try {
    symlinkSync(join(wd, 'gone'), join(wd, 'a-dangling'));
    symlinkSync(join(wd, 'gone2'), join(wd, 'z-dangling'));
    writeFileSync(join(wd, 'm_VeritySense_PPG.txt'), 'x');
    mkdirSync(join(wd, 'sub'));
    symlinkSync(join(wd, 'gone3'), join(wd, 'sub', 's-dangling'));
    const un = [];
    const got = walk(wd, [], un);
    fail += ok(got.length === 1 && /m_VeritySense_PPG\.txt$/.test(got[0].p), '2624 · the walk keeps the file beside two bad entries');
    fail += ok(un.length === 3 && un.some((u) => /sub.s-dangling: /.test(u)) && un.every((u) => /dangling: /.test(u)), '2624 · …and names each bad entry with its error, in a subdirectory too');
    const noDir = [];
    walk(join(wd, 'nope'), [], noDir);
    fail += ok(noDir.length === 1 && /nope: /.test(noDir[0]), '2624 · a directory that does not list is named');
  } finally {
    rmSync(wd, { recursive: true, force: true });
  }
  const cleanRow = [{ ok: true, shape: 'majority', dissenters: [2], peakArgmax: 0, snrPick: 0 }];
  const short = corpusVerdictOf(cleanRow, { unread: ['/x: EACCES'] });
  fail += ok(short.status === 'SHORTFALL' && /1 entr\(ies\)/.test(short.reason) && short.result.unreadEntries === 1, '2624 · a clean run with an unread entry is a SHORTFALL that counts it');
  fail += ok(corpusVerdictOf(cleanRow).status === 'PASS' && corpusVerdictOf(cleanRow).result.unreadEntries === 0, '2624 · CONTROL · the same run with no unread entry still passes');
  console.log(fail ? `\nselftest: ${fail} FAILURE(S) of ${ASSERTED}` : `\nselftest: all ${ASSERTED} assertions passed`);
  return fail;
}

export function verdictSample() {
  const at = '2026-11-03T00:00:00Z';
  /* The sample carries a one-entry table, because the real one names 13 files and 12 of them would
     read as orphans beside a single sampled row. */
  return censusVerdictOf([{ in: 'ppgdex-dsp.js', line: 1, callee: 'consensusBeats', rule: SHIPPED_RULE, expr: 'refIdxUsed', why: 'sample' }], {
    at,
    declared: { 'ppgdex-dsp.js': SHIPPED_RULE }
  });
}

if (isCliEntry(import.meta.url)) {
  const argv = process.argv.slice(2);
  refuseUnknownArgvOrExit(argv, { valued: ['--dir', '--max'], boolean: ['--census', '--json', '--selftest', '--verdict-sample'] }, { tool: 'consensus-refpick-dissent' });
  const has = (f) => argv.includes(f);
  const val = (f, d) => {
    const i = argv.indexOf(f);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
  };
  if (has('--selftest')) process.exit(selftest() ? 1 : 0);
  if (has('--verdict-sample')) {
    console.log(JSON.stringify(verdictSample()));
    process.exit(0);
  }
  const DIR = val('--dir', null);
  if (!DIR) {
    const rows = censusRows(ROOT);
    const v = censusVerdictOf(rows, { commit: gitCommitOf(ROOT).commit, commitReason: gitCommitOf(ROOT).reason });
    if (has('--json')) console.log(JSON.stringify({ rows, verdict: v }, null, 2));
    else {
      console.log(`${CONSUMER} reference-pick census — which rule chooses the channel every foot is derived on\n`);
      console.log('file                                            line  rule                  declared              read      expr');
      const audit = declarationAudit(rows);
      for (const r of audit.rows)
        console.log(
          `${r.in.padEnd(46)}  ${String(r.line).padStart(4)}  ${r.rule.padEnd(20)}  ${(r.declarationState === 'declared' ? r.declaredRule : r.declarationState.toUpperCase()).padEnd(20)}  ${r.read.padEnd(8)}  ${r.expr || '—'}`
        );
      for (const f of audit.orphans) console.log(`${f.padEnd(46)}     —  ORPHAN                a declared file no call site answers for`);
      console.log('');
      printVerdict(v);
    }
    process.exit(v.status === 'PASS' ? 0 : 1);
  }
  const B = await import(pathToFileURL(join(ROOT, 'tools/build-core.js')).href);
  classicify = B.classicify || B.default?.classicify;
  const P = realm(['clock.js', 'kernel-constants.js', 'metric-registry.js', 'ppgdex-registry.js', 'ppgdex-morph.js', 'ppgdex-dsp.js']).PPGDSP;
  const commitOf = gitCommitOf(ROOT);
  const snapBefore = snapshotEntries(DIR, { list: listVerityPpg, unit: PPG_UNIT });
  const unread = [];
  const files = walk(DIR, [], unread)
    .filter((f) => PPG_RE.test(f.p))
    .sort((a, b) => b.size - a.size)
    .slice(0, Number(val('--max', MAX_NIGHTS)));
  console.log(`${CONSUMER} reference pick vs the polarity dissenter — ${files.length} Verity PPG file(s), pre-correction\n`);
  console.log('file                                                nCh  shape       dissenters  peak-argmax  snr-pick');
  const nights = [];
  for (const f of files) {
    const n = measureNight(P, f.p);
    nights.push(n);
    const name = relative(DIR, f.p);
    console.log(
      `${name.padEnd(50)}  ${String(n.nCh).padStart(3)}  ${(n.shape || '—').padEnd(10)}  ${(n.dissenters.join(',') || '—').padEnd(10)}  ${String(n.peakArgmax ?? '—').padStart(11)}  ${String(n.snrPick ?? '—').padStart(8)}${n.ok ? '' : `   (${n.why})`}`
    );
  }
  const population = populationVerdict(snapBefore, snapshotEntries(DIR, { list: listVerityPpg, unit: PPG_UNIT }), {
    tool: TOOL,
    commit: commitOf.commit,
    commitReason: commitOf.reason,
    evidence: [TOOL]
  });
  if (unread.length) console.log(`\n∅ ${unread.length} entr(ies) could not be read, so the files they hold were never offered: ${unread.slice(0, 3).join(' · ')}`);
  const v = corpusVerdictOf(nights, { commit: commitOf.commit, commitReason: commitOf.reason, unread });
  if (has('--json')) console.log(JSON.stringify({ nights, population, verdict: v }, null, 2));
  else {
    console.log('');
    console.log(ruleLine(population));
    console.log(`POPULATION (tepna.verdict/1): ${JSON.stringify(population)}`);
    console.log('');
    printVerdict(v);
  }
  process.exit(v.status === 'PASS' ? 0 : 1);
}
