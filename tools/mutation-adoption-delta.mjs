// Copyright 2026 Michal Planicka
// SPDX-License-Identifier: Apache-2.0
//
// mutation-adoption-delta.mjs — did adopting those drafts actually KILL anything?
//
// MUTATION-ACCOUNTING-LOOP §E3, closing §3-G4: "nothing re-runs mutation after adoption to confirm
// the adopted assertions kill their mutants; the only post-adoption re-sweep ever done was an
// untracked 13-line shell loop with a hand-copied journal backup and no delta computation."
//
// Adoption's value has until now been inferred BY CONSTRUCTION — a draft was written to discriminate
// a surviving mutant, therefore adopting it kills that mutant. That inference is reasonable and it is
// not a measurement. This measures it: previously-SURVIVED mutants that are now KILLED, each
// attributed to the group that killed it via the journal's `ks`.
//
// THE VERDICT VOCABULARY HAS FOUR VALUES, NOT TWO, AND THE FOURTH IS WHY THIS FILE IS CAREFUL.
// A journal line is written when a mutant is PLANNED (`{k}`) and rewritten when it is JUDGED
// (`{k,v,ks}`), so a journal must be read LAST-WRITE-WINS PER KEY — see parseJournal.
//
// ⚠️ COUNT KEYS, NOT LINES, AND THIS FILE'S FIRST DRAFT GOT IT WRONG. Across the 30 committed
// journals there are 12990 LINES carrying no `v` at all against 12982 that carry one — which reads
// like half the corpus was never judged, and is a plan-line artifact. Resolved per key: 6818
// SURVIVED, 5987 KILLED, 93 INVALID, and **8 UNJUDGED — 0.06 %**. Nearly every no-`v` line is a plan
// superseded by its own verdict moments later.
//
// The rarity is not a reason to fold UNJUDGED into SURVIVED; it is the reason folding it in would be
// hard to notice. Eight mutants is invisible beside 12906 and material beside a delta of three.
//
//   `v !== 'KILLED'` IS NOT "SURVIVED". It is "survived, or invalid, or never actually ran".
//
// Treating UNJUDGED as surviving would put mutants nobody ever measured into the before-set, and any
// of them that run and die in the after-sweep would then be credited to adoption. The delta would be
// positive because THE SWEEP FINISHED, not because the assertions bite. So UNJUDGED is its own class
// here, is never a delta term, and is REPORTED — a mutant that stopped terminating between two
// sweeps is a finding about the harness, not a rounding error.
//
// ABSENT is the same argument at a different scale, and on a PARTIAL after-sweep it is the LARGE
// class: a mutant the after-sweep never reached is not a survivor either. The delta over a partial
// sweep is therefore a LOWER BOUND over the mutants actually judged, and must be quoted that way.
//
// WRITE-ROOT READING (brief WRITE-ROOT-ADOPTION-2026-11-03 §3, `pending` row 2026-12-19). `--write`
// edits the drafts file and the metrics ledger in the mutation state folder, which the worktrees of one
// clone share. Git tracks neither. The row stays pending, as the brief asks.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { readScopeHeader } from './mutate.mjs';
import { exitFor } from './verdict-exit.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
/* Journal keys are NUL-separated: `line \0 operator \0 before \0 after` (mutate.mjs). Written as an
   ESCAPE, never as a literal NUL byte — a literal one makes this file binary to `grep`, which is the
   exact trap `manifest-gate.js` already sets in this repo and which cost a session a false clean
   search this month. Splitting on a space would also be wrong: the before/after halves are source
   lines full of spaces. */
const NUL = '\u0000';

/** Where the drafts live — machine-local, never committed. Same resolution as verify-drafts.mjs: the
 *  git COMMON dir, so a worktree (which CLAUDE.md §👥.1 mandates for this work) resolves to the
 *  primary checkout's store rather than reporting a silent "no drafts". */
export function draftsDir(root = ROOT, { run = execFileSync } = {}) {
  try {
    const common = String(run('git', ['rev-parse', '--git-common-dir'], { cwd: root, encoding: 'utf8' })).trim();
    return join(resolve(root, common), 'tepna-mutation');
  } catch {
    return join(root, '.git', 'tepna-mutation');
  }
}

/** One journal line per mutant KEY, LAST write wins — a planned line is later rewritten with its
 *  verdict, and a resumed sweep appends. Reading first-wins would report the plan, not the result. */
export function parseJournal(text, { keepVerdict = false } = {}) {
  const byKey = new Map();
  for (const line of String(text).split('\n')) {
    const s = line.trim();
    if (!s) continue;
    let rec;
    try {
      rec = JSON.parse(s);
    } catch {
      continue; // a torn last line from an interrupted sweep is not a verdict
    }
    if (!rec || typeof rec.k !== 'string') continue;
    /* A START LINE AFTER A VERDICT. `mutate.mjs` writes `{k}` each time a mutant runs, and an
       `--incremental` run appends, so a run that stops before its verdict leaves `{k,v}` then `{k}`.
       `readJournal` in mutate.mjs keeps that verdict. The two journals need different answers:
       BEFORE (`keepVerdict`): the verdict was measured, so it stays — or a measured survivor reads as
       "never judged" and its later kill is credited nowhere.
       AFTER: the key stays UNJUDGED. The older verdict there can come from the suite before the
       adoption, and it must not count as "still surviving". */
    if (keepVerdict && rec.v === undefined && byKey.has(rec.k)) continue;
    byKey.set(rec.k, rec);
  }
  return byKey;
}

/** Journal lines that are no record. The skip is right and its COUNT is evidence: a truncated journal
 *  loses its last verdicts, and nothing else in the output shows that the input was short. */
export function tornLines(text) {
  let n = 0;
  for (const line of String(text).split('\n')) {
    if (!line.trim()) continue;
    try {
      JSON.parse(line);
    } catch {
      n++;
    }
  }
  return n;
}

/** Evidence that the two sweeps read DIFFERENT SOURCE. A key is `line NUL op NUL before NUL after`, and
 *  `before` is the text of that line. Adoption adds tests and not source, so a line number that both
 *  journals mutate must carry the same text in both. `moved` counts the ones that do not. */
export function sourceDrift(before, after) {
  const textAt = (m) => {
    const at = new Map();
    for (const k of m.keys()) {
      const [line, , text] = k.split(NUL);
      if (text === undefined) continue;
      if (!at.has(line)) at.set(line, new Set());
      at.get(line).add(text);
    }
    return at;
  };
  const B = textAt(before);
  const A = textAt(after);
  let shared = 0;
  let moved = 0;
  for (const [line, texts] of B) {
    if (!A.has(line)) continue;
    shared++;
    if (![...texts].some((t) => A.get(line).has(t))) moved++;
  }
  return { shared, moved };
}

/** Why a journal is not a sweep of `file`, or null. The scope header names the file; an older journal
 *  has no header and stays unverified. */
export function wrongFile(text, file, which) {
  const h = readScopeHeader(text);
  return h && h.file && basename(h.file) !== basename(file) ? `the ${which}-journal is a sweep of ${h.file}, not of ${file}` : null;
}

/** The four classes, named. `UNJUDGED` is planned-but-never-judged: non-termination, budget stop,
 *  interruption. Deliberately NOT folded into SURVIVED — see this file's header. */
export function classify(rec) {
  if (!rec) return 'ABSENT';
  const v = rec.v;
  if (v === 'KILLED' || v === 'SURVIVED' || v === 'INVALID') return v;
  return 'UNJUDGED';
}

/**
 * The delta core — pure, so the selftest pins it without a sweep.
 *
 * `adopted` is the set of group titles the adoption batch added. A newly-killed mutant is credited to
 * adoption only if the journal names one of those groups in `ks`; a kill by a pre-existing group is a
 * REAL kill and NOT adoption's, and is reported separately rather than quietly absorbed.
 */
export function adoptionDelta({ before, after, adopted = [] }) {
  const adoptedSet = new Set(adopted);
  const out = {
    killedByAdopted: [],
    killedByOther: [],
    killedUnattributed: [],
    stillSurviving: 0,
    regressed: [], // KILLED before, SURVIVED after — an adoption that BROKE a kill
    invalidAfter: [], // a verdict before, INVALID after — the after-sweep could not judge it
    unjudgedBefore: 0,
    unjudgedAfter: 0,
    newlyUnjudged: [], // terminated before, does not now — a harness finding
    absentAfter: 0,
    survivorsBefore: 0,
    survivorsAbsent: 0, // survivors the after-sweep never planned: neither killed nor surviving
    drift: sourceDrift(before, after),
    beforeTotal: before.size,
    afterTotal: after.size
  };
  for (const [k, b] of before) {
    const cb = classify(b);
    if (cb === 'UNJUDGED') out.unjudgedBefore++;
    if (cb === 'SURVIVED') out.survivorsBefore++;
    const a = after.get(k);
    const ca = classify(a);
    if (ca === 'UNJUDGED') {
      out.unjudgedAfter++;
      if (cb === 'SURVIVED' || cb === 'KILLED') out.newlyUnjudged.push({ k, was: cb });
      continue; // never a delta term in either direction
    }
    if (ca === 'ABSENT') {
      out.absentAfter++;
      if (cb === 'SURVIVED') out.survivorsAbsent++;
      continue;
    }
    if (ca === 'INVALID') {
      /* A mutant with a measured verdict that the after-sweep could not judge (a red environment). It
         is no kill and no survivor, and without a count of its own the terms do not sum. */
      if (cb === 'SURVIVED' || cb === 'KILLED') out.invalidAfter.push({ k, was: cb });
      continue;
    }
    if (cb === 'KILLED' && ca === 'SURVIVED') {
      out.regressed.push({ k, wasKilledBy: Array.isArray(b.ks) ? b.ks : [] });
      continue;
    }
    if (cb !== 'SURVIVED') continue; // only a MEASURED survivor can become a measured kill
    if (ca === 'SURVIVED') {
      out.stillSurviving++;
      continue;
    }
    if (ca !== 'KILLED') continue;
    const ks = Array.isArray(a.ks) ? a.ks : [];
    if (!ks.length) out.killedUnattributed.push({ k, ks });
    else if (ks.some((g) => adoptedSet.has(g))) out.killedByAdopted.push({ k, ks: ks.filter((g) => adoptedSet.has(g)) });
    else out.killedByOther.push({ k, ks });
  }
  out.delta = out.killedByAdopted.length;
  return out;
}

/** The metrics row. Dated by the caller — no clock inside a pure function.
 *  `id` names the measurement by its two inputs and its adopted groups, so one measurement has one row. */
export function metricsRow(file, adopted, d, stamp, id = null) {
  return {
    date: stamp,
    id,
    file,
    adoptedGroups: adopted.length,
    delta: d.delta,
    killedByOther: d.killedByOther.length,
    killedUnattributed: d.killedUnattributed.length,
    stillSurviving: d.stillSurviving,
    regressed: d.regressed.length,
    invalidAfter: d.invalidAfter.length,
    unjudgedBefore: d.unjudgedBefore,
    unjudgedAfter: d.unjudgedAfter,
    newlyUnjudged: d.newlyUnjudged.length,
    beforeTotal: d.beforeTotal,
    afterTotal: d.afterTotal,
    absentAfter: d.absentAfter,
    survivorsBefore: d.survivorsBefore,
    survivorsAbsent: d.survivorsAbsent,
    linesMoved: d.drift.moved,
    linesShared: d.drift.shared
  };
}

export function measurementId(file, beforeText, afterText, adopted) {
  const h = createHash('sha256');
  for (const part of [file, beforeText, afterText, JSON.stringify([...adopted].sort())]) h.update(createHash('sha256').update(part).digest());
  return h.digest('hex').slice(0, 16);
}

/** Append the row unless the ledger holds that measurement. A second `--write` of one command used to
 *  add a second, identical row, so a sum over the ledger counted each kill twice (Shrike 799). */
export function withRow(ledger, row) {
  const s = String(ledger);
  for (const line of s.split('\n')) {
    try {
      if (line.trim() && JSON.parse(line).id === row.id) return null;
    } catch {
      /* a torn ledger line is no match; the append below starts on its own line */
    }
  }
  return (s && !s.endsWith('\n') ? '\n' : '') + JSON.stringify(row) + '\n';
}

const MARK_A = '/* -- ADOPTION DELTA (tools/mutation-adoption-delta.mjs) ------------------------------';
const MARK_B = '-- end ADOPTION DELTA -- */';

/** More than half of the shared lines carry other text: the two sweeps read different source, and the
 *  mutants that still match do so by chance of position. */
const MOVED_SHARE = 0.5;

/** Why these two journals cannot give a delta, or null. With no shared mutant every term is 0 by
 *  construction, and "MEASURED DELTA: 0" then reads as an adoption that killed nothing. */
export function refusalFor(d) {
  if (!d.beforeTotal || !d.afterTotal) return `${!d.beforeTotal ? 'the before' : 'the after'}-journal holds no mutant`;
  if (d.absentAfter === d.beforeTotal) return `no mutant of the before-journal (${d.beforeTotal}) is in the after-journal (${d.afterTotal})`;
  if (d.survivorsBefore && d.survivorsAbsent === d.survivorsBefore) return `none of the ${d.survivorsBefore} survivor(s) of the before-journal is in the after-journal`;
  if (d.drift.shared && d.drift.moved / d.drift.shared > MOVED_SHARE) return `the two journals describe different source: ${d.drift.moved} of ${d.drift.shared} shared line number(s) carry other text`;
  return null;
}

/** Render the block that goes beside the drafts. The drafts' own CONTENT is never touched — the same
 *  contract verify-drafts.mjs holds: this reports about drafts, it does not rewrite them. */
export function deltaBlock(file, adopted, d, stamp) {
  const L = [];
  L.push(MARK_A);
  L.push(`   ${file} — measured ${stamp} by re-sweeping under current identity.`);
  L.push('');
  L.push(`   MEASURED DELTA: ${d.delta} previously-SURVIVED mutant(s) are now KILLED by an adopted group.`);
  L.push(`   over ${d.survivorsBefore - d.survivorsAbsent} of ${d.survivorsBefore} before-survivor(s) that the after-sweep planned${d.survivorsAbsent ? ' — a LOWER BOUND' : ''}.`);
  if (d.killedByOther.length) L.push(`   ${d.killedByOther.length} more became killed by a group this batch did NOT add — real, but not adoption's.`);
  if (d.killedUnattributed.length) L.push(`   ${d.killedUnattributed.length} became killed with no group recorded — unattributable, credited nowhere.`);
  L.push(`   still surviving: ${d.stillSurviving}`);
  if (d.absentAfter) L.push(`   ABSENT from the after-journal: ${d.absentAfter} of ${d.beforeTotal} — that sweep never planned them, so they are no term of the delta.`);
  if (d.drift.moved) L.push(`   SOURCE MOVED: ${d.drift.moved} of ${d.drift.shared} line number(s) in both journals carry other text, so the two sweeps did not read one source.`);
  if (d.torn && (d.torn.before || d.torn.after)) L.push(`   TORN journal lines skipped: ${d.torn.before} before, ${d.torn.after} after — a verdict on one of them is lost.`);
  if (d.invalidAfter.length) L.push(`   INVALID after: ${d.invalidAfter.length} mutant(s) had a verdict before and the after-sweep could not judge them — no delta term.`);
  if (d.regressed.length) L.push(`   REGRESSED: ${d.regressed.length} mutant(s) were KILLED before and SURVIVE now.`);
  L.push('');
  L.push(`   UNJUDGED (planned, never judged — non-termination, budget, interruption): ${d.unjudgedBefore} -> ${d.unjudgedAfter}.`);
  L.push('   Not a delta term in either direction. `v !== KILLED` is not `SURVIVED`, and counting it');
  L.push('   as such would credit adoption for mutants nobody ever measured.');
  if (d.newlyUnjudged.length) L.push(`   ${d.newlyUnjudged.length} mutant(s) terminated before and do NOT now — a harness finding, not a delta.`);
  L.push('');
  for (const m of d.killedByAdopted.slice(0, 12)) {
    const parts = String(m.k).split(NUL);
    L.push(`     + line ${parts[0]}  ${parts[1] || ''}`);
    L.push(`         killed by: ${String(m.ks[0]).slice(0, 88)}`);
  }
  if (d.killedByAdopted.length > 12) L.push(`     ... and ${d.killedByAdopted.length - 12} more`);
  L.push(MARK_B);
  return L.join('\n');
}

/** Why the block in a drafts file cannot be replaced, or null. A start mark with no end mark is a torn
 *  block. A second start mark before the first end mark is what one write of the old code left after a
 *  torn block. In the two cases a replace from the first start mark to the next end mark removes the
 *  draft text between them, and that text has no copy. */
export function blockFault(existing) {
  const s = String(existing);
  const i = s.indexOf(MARK_A);
  if (i < 0) return null;
  const lineOf = (at) => s.slice(0, at).split('\n').length;
  const j = s.indexOf(MARK_B, i);
  if (j < 0) return `line ${lineOf(i)} starts an ADOPTION DELTA block that has no end mark`;
  const i2 = s.indexOf(MARK_A, i + MARK_A.length);
  if (i2 >= 0 && i2 < j) return `line ${lineOf(i2)} starts a second ADOPTION DELTA block before the block of line ${lineOf(i)} ends`;
  return null;
}

/** Insert or REPLACE the block, idempotently. Anything outside the markers is preserved byte-for-byte.
 *  It throws on a `blockFault`: `main` asks first and refuses, and no other caller can delete drafts. */
export function upsertBlock(existing, block) {
  const s = String(existing);
  const fault = blockFault(s);
  if (fault) throw new Error(fault);
  const i = s.indexOf(MARK_A);
  if (i < 0) return (s.endsWith('\n') || s === '' ? s : `${s}\n`) + block + '\n';
  const j = s.indexOf(MARK_B, i);
  return s.slice(0, i) + block + s.slice(j + MARK_B.length);
}

/** Two paths that name one file, also through a link. A path that does not resolve is not the same. */
export function samePath(a, b, { real = realpathSync } = {}) {
  try {
    return real(a) === real(b);
  } catch {
    return false;
  }
}

/** The global handles a source file assigns (`root.CpapEdf =`, `global.PPGDSP =`), lowercased. A
 *  `==` comparison is not an assignment. */
export function fileHandles(srcText) {
  const out = new Set();
  for (const m of String(srcText || '').matchAll(/\b(?:root|global|globalThis|window|self)\.([A-Za-z_$][\w$]*)\s*=(?!=)/g)) out.add(m[1].toLowerCase());
  return out;
}

/** Group titles a drafts-adoption batch added, read from the suite by TAG rather than by name — the
 *  tag `mutation-drafts` is the batch's own marker and survives a title rewrite.
 *  Batch 1 tags a group by file stem (`cpapdex-dsp`); batch 2 and later tag it by the lowercased
 *  handle the file assigns (`cpapdsp`, `cpapedf`, `oxydex`). `srcText` is optional and additive: with
 *  it, a tag TOKEN equal to one of the file's handles also matches. Without it, only the stem does,
 *  and every b2/b3 group stays invisible. */
export function adoptedGroupTitles(suiteText, fileStem, srcText = '') {
  const out = [];
  const handles = fileHandles(srcText);
  const re = /group\(\s*'((?:[^'\\]|\\.)*)'\s*,\s*'([^']*mutation-drafts[^']*)'/g;
  let m = re.exec(String(suiteText));
  while (m) {
    const title = m[1].replace(/\\'/g, "'");
    const tag = m[2];
    const byHandle = tag.split('·').some((t) => handles.has(t.trim().toLowerCase()));
    if (!fileStem || tag.includes(fileStem) || byHandle) out.push(title);
    m = re.exec(String(suiteText));
  }
  return out;
}

// -- selftest ------------------------------------------------------------------------------------
function selftest() {
  let pass = 0;
  let fail = 0;
  const ck = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (ok) pass++;
    else {
      fail++;
      console.log(`  x ${name}\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`);
    }
  };
  const J = (recs) => parseJournal(recs.map((r) => JSON.stringify(r)).join('\n'));

  ck('journal: the verdict line overrides the earlier plan line', classify(J([{ k: 'a' }, { k: 'a', v: 'KILLED', ks: ['G'] }]).get('a')), 'KILLED');
  ck('journal: a plan line with no verdict is UNJUDGED, not SURVIVED', classify(J([{ k: 'a' }]).get('a')), 'UNJUDGED');
  ck('journal: a torn line is skipped, not guessed', parseJournal('{"k":"b"').size, 0);

  const ADOPTED = ['mutation drafts — cpapdex'];

  // 1 - POSITIVE: a survivor becomes killed BY an adopted group
  const d1 = adoptionDelta({
    before: J([
      { k: 'm1', v: 'SURVIVED' },
      { k: 'm2', v: 'SURVIVED' }
    ]),
    after: J([
      { k: 'm1', v: 'KILLED', ks: ADOPTED },
      { k: 'm2', v: 'SURVIVED' }
    ]),
    adopted: ADOPTED
  });
  ck('positive: one survivor is killed by the adopted group', d1.delta, 1);
  ck('positive: the other is still surviving', d1.stillSurviving, 1);

  /* 2 - THE NULL CONTROL, and it is the assertion this tool must be trusted by. A no-op adoption —
     the after-sweep identical to the before — must measure EXACTLY zero. A delta that cannot produce
     zero on an unchanged pair is not measuring adoption, it is measuring the sweep. */
  const same = [
    { k: 'm1', v: 'SURVIVED' },
    { k: 'm2', v: 'KILLED', ks: ['pre-existing group'] }
  ];
  const d2 = adoptionDelta({ before: J(same), after: J(same), adopted: ADOPTED });
  ck('NULL CONTROL: a no-op adoption measures zero', d2.delta, 0);
  ck('NULL CONTROL: ...and does not invent a regression', d2.regressed.length, 0);
  ck('NULL CONTROL: ...and does not re-credit the pre-existing kill', d2.killedByOther.length, 0);

  /* 3 - A kill by a group this batch did not add is REAL and is NOT adoption's. Without this the
     delta silently absorbs every other improvement that landed in the same window. */
  const d3 = adoptionDelta({
    before: J([{ k: 'm1', v: 'SURVIVED' }]),
    after: J([{ k: 'm1', v: 'KILLED', ks: ['some other group'] }]),
    adopted: ADOPTED
  });
  ck('a kill by a non-adopted group is not credited to adoption', d3.delta, 0);
  ck('...but it IS reported, not discarded', d3.killedByOther.length, 1);

  /* 4 - UNJUDGED is not SURVIVED — the header's whole argument, planted in both directions. */
  const d4 = adoptionDelta({ before: J([{ k: 'm1' }]), after: J([{ k: 'm1', v: 'KILLED', ks: ADOPTED }]), adopted: ADOPTED });
  ck('a mutant that never RAN before cannot be a newly-killed survivor', d4.delta, 0);
  const d5 = adoptionDelta({ before: J([{ k: 'm1', v: 'SURVIVED' }]), after: J([{ k: 'm1' }]), adopted: ADOPTED });
  ck('a mutant that stopped terminating is not counted as still-surviving', d5.stillSurviving, 0);
  ck('...it is reported as newly UNJUDGED', d5.newlyUnjudged.length, 1);

  /* 5 - REGRESSION: an adoption that BREAKS an existing kill must be loud. */
  const d6 = adoptionDelta({ before: J([{ k: 'm1', v: 'KILLED', ks: ['G'] }]), after: J([{ k: 'm1', v: 'SURVIVED' }]), adopted: ADOPTED });
  ck('a kill that became a survivor is reported as a REGRESSION', d6.regressed.length, 1);
  ck('...and never as a negative delta', d6.delta, 0);

  /* 5b - journals that share no mutant give no delta, never a 0. */
  const gone = adoptionDelta({ before: J([{ k: 'm1', v: 'SURVIVED' }]), after: J([{ k: 'm9', v: 'KILLED', ks: ['G'] }]), adopted: ADOPTED });
  ck('two journals with no shared mutant are refused', /no mutant of the before-journal \(1\)/.test(refusalFor(gone) || ''), true);
  ck('...two empty journals are refused', /before-journal holds no mutant/.test(refusalFor(adoptionDelta({ before: J([]), after: J([]) })) || ''), true);
  ck('...an empty after-journal is refused', /after-journal holds no mutant/.test(refusalFor(adoptionDelta({ before: J([{ k: 'm1', v: 'SURVIVED' }]), after: J([]) })) || ''), true);
  ck('...and a real pair is not', refusalFor(d6), null);
  const part = adoptionDelta({
    before: J([
      { k: 'm1', v: 'SURVIVED' },
      { k: 'm2', v: 'SURVIVED' }
    ]),
    after: J([{ k: 'm1', v: 'SURVIVED' }]),
    adopted: ADOPTED
  });
  ck('a mutant the after-sweep never planned is printed', deltaBlock('x.js', ADOPTED, part, '2026-01-01').includes('ABSENT from the after-journal: 1 of 2'), true);

  /* 5c - Shrike 799: a delta over two different sources, and what the after-sweep never planned. */
  const key = (line, text) => [line, 'op', text, 'x'].join(NUL);
  const S = (line, text, v = 'SURVIVED', ks) => ({ k: key(line, text), v, ks });
  ck('the block states its population', deltaBlock('x.js', ADOPTED, part, '2026-01-01').includes('over 1 of 2 before-survivor(s) that the after-sweep planned — a LOWER BOUND.'), true);
  ck('...and a full pair is no lower bound', deltaBlock('x.js', ADOPTED, d1, '2026-01-01').includes('over 2 of 2 before-survivor(s) that the after-sweep planned.'), true);
  const lostSurvivors = adoptionDelta({ before: J([S('1', 'a'), S('2', 'b', 'KILLED', ['G'])]), after: J([S('2', 'b', 'KILLED', ['G'])]), adopted: ADOPTED });
  ck('a pair that shares no SURVIVOR is refused, though it shares a kill', /none of the 1 survivor/.test(refusalFor(lostSurvivors) || ''), true);
  const shifted = adoptionDelta({ before: J([S('1', 'a'), S('2', 'b'), S('3', 'c')]), after: J([S('1', 'a'), S('2', 'a2'), S('3', 'b')]), adopted: ADOPTED });
  ck('lines that carry other text are counted', shifted.drift, { shared: 3, moved: 2 });
  ck('...and a mostly moved source is refused', /different source: 2 of 3/.test(refusalFor(shifted) || ''), true);
  const oneMoved = adoptionDelta({ before: J([S('1', 'a'), S('2', 'b'), S('3', 'c')]), after: J([S('1', 'a'), S('2', 'b'), S('3', 'z')]), adopted: ADOPTED });
  ck('a small move is measured, and the block says so', [refusalFor(oneMoved), deltaBlock('x.js', ADOPTED, oneMoved, '2026-01-01').includes('SOURCE MOVED: 1 of 3')], [null, true]);
  ck('CONTROL: one source has no moved line', deltaBlock('x.js', ADOPTED, d1, '2026-01-01').includes('SOURCE MOVED'), false);
  const head = (f) => JSON.stringify({ h: 'scope', v: 1, file: f }) + '\n';
  ck('a journal of another file is refused', wrongFile(head('b.js'), 'a.js', 'after'), 'the after-journal is a sweep of b.js, not of a.js');
  ck('...its own file and a journal with no header are not', [wrongFile(head('a.js'), 'a.js', 'after'), wrongFile('{"k":"a"}', 'a.js', 'after')], [null, null]);
  ck('a torn line is counted', tornLines('{"k":"a"}\n{"k":"b"'), 1);
  ck('...and printed', deltaBlock('x.js', ADOPTED, { ...d1, torn: { before: 0, after: 2 } }, '2026-01-01').includes('TORN journal lines skipped: 0 before, 2 after'), true);

  /* 5d - one measurement, one row. */
  const id = measurementId('x.js', 'B', 'A', ADOPTED);
  const row1 = metricsRow('x.js', ADOPTED, part, '2026-01-01', id);
  const led = withRow('', row1);
  ck('the row carries its population', [row1.beforeTotal, row1.afterTotal, row1.absentAfter, row1.survivorsBefore, row1.survivorsAbsent], [2, 1, 1, 2, 1]);
  ck('a second write of one measurement adds no row, on any day', withRow(led, metricsRow('x.js', ADOPTED, part, '2026-01-02', id)), null);
  ck('...another after-journal adds one', withRow(led, metricsRow('x.js', ADOPTED, part, '2026-01-01', measurementId('x.js', 'B', 'A2', ADOPTED))) !== null, true);
  ck('a torn ledger tail does not swallow the new row', withRow('{"id":', row1).startsWith('\n'), true);

  // 6 - the block is idempotent: re-running replaces, never accumulates
  const blk = deltaBlock('x.js', ADOPTED, d1, '2026-01-01');
  const once = upsertBlock('body\n', blk);
  ck('block upsert is idempotent', upsertBlock(once, blk) === once, true);
  ck('...and preserves the content outside it', upsertBlock(once, blk).startsWith('body\n'), true);
  const re2 = upsertBlock(once, deltaBlock('x.js', ADOPTED, d3, '2026-01-02'));
  ck('...and a second measurement replaces the first', re2.includes('2026-01-02') && !re2.includes('2026-01-01'), true);

  // 7 - group discovery reads the TAG, so a retitled group is still found
  const suite = "group('mutation drafts — cpapdex: recorded outputs', 'mutation-drafts · cpapdex-dsp · mutation · adopted-draft', function (T) {";
  ck('adopted groups are found by tag', adoptedGroupTitles(suite, 'cpapdex-dsp'), ['mutation drafts — cpapdex: recorded outputs']);
  ck('...and a different file does not match', adoptedGroupTitles(suite, 'oxydex-dsp'), []);

  /* 8 - BATCH 2 AND LATER ARE TAGGED BY THE GLOBAL HANDLE, NOT THE FILE STEM. `mutation-drafts-b2/b3`
     groups carry `cpapdsp`, `cpapedf`, `oxydex`, `ppgdsp`, `pulsedex`: the lowercased handle the file
     assigns (`root.CpapEdf =`). Matched by stem alone, a b3 group is invisible, its kills land in
     killedByOther, and the batch-3 delta §E3 asks for reads 0 by construction. */
  const b3 =
    "group(\n  'mutation drafts b3 — CpapEdf: recorded outputs',\n  'mutation-drafts · mutation-drafts-b3 · cpapedf · mutation · adopted-draft · realm-verified',\n  function (T) {\n" +
    "group(\n  'mutation drafts b2 — OXYCross: recorded outputs',\n  'mutation-drafts · mutation-drafts-b2 · oxycross · mutation · adopted-draft',\n  function (T) {";
  ck('a b3 group is found by the handle its file assigns', adoptedGroupTitles(b3, 'cpapdex-edf', 'root.CpapEdf = { readEDF };'), ['mutation drafts b3 — CpapEdf: recorded outputs']);
  ck('...the handle is a whole TOKEN, so OxyDex does not claim OXYCross', adoptedGroupTitles(b3, 'oxydex-dsp', 'root.OxyDex = OxyDex;'), []);
  ck('...and a comparison is not an assignment', adoptedGroupTitles(b3, 'cpapdex-edf', 'if (root.CpapEdf == null) {}'), []);
  /* The tree itself: each batch-3 file must reach its own b3 group. This is the assertion that was
     false on 4ca6b91cc for all five. */
  const realSuite = readFileSync(join(ROOT, 'tests', 'dex-tests.js'), 'utf8');
  for (const f of ['cpapdex-dsp.js', 'cpapdex-edf.js', 'oxydex-dsp.js', 'ppgdex-dsp.js', 'pulsedex-dsp.js']) {
    const got = adoptedGroupTitles(realSuite, f.replace(/\.js$/, ''), readFileSync(join(ROOT, f), 'utf8')).filter((t) => t.startsWith('mutation drafts b3 '));
    ck(`tree: ${f} reaches exactly one batch-3 group`, got.length, 1);
  }

  console.log(`\nmutation-adoption-delta selftest: ${pass} passed, ${fail} failed`);
  return fail === 0 ? 0 : 1;
}

// -- CLI -----------------------------------------------------------------------------------------
function main(argv) {
  const has = (f) => argv.includes(f);
  const opt = (f, d = null) => {
    const i = argv.indexOf(f);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
  };
  refuseUnknownArgvOrExit(argv, { valued: ['--file', '--before', '--after'], boolean: ['--selftest', '--write', '--json'] }, { tool: 'mutation-adoption-delta' });
  if (has('--selftest')) return selftest();
  const file = opt('--file');
  const beforeP = opt('--before');
  const afterP = opt('--after');
  if (!file || !beforeP || !afterP) {
    console.log('usage: node tools/mutation-adoption-delta.mjs --file <src.js> --before <journal.jsonl> --after <journal.jsonl> [--write] [--json]');
    console.log('       node tools/mutation-adoption-delta.mjs --selftest');
    console.log('');
    console.log('Produce the after-journal with:  node tools/mutate.mjs --file <src.js> --journal <path>');
    console.log('(--journal keeps the re-sweep OFF the committed journal, so the before-state survives the measurement.)');
    return 2;
  }
  for (const p of [beforeP, afterP]) {
    if (!existsSync(p)) {
      console.error(`refusing: ${p} does not exist. An absent journal is not an empty one.`);
      return 2;
    }
  }
  const suitePath = join(ROOT, 'tests', 'dex-tests.js');
  const stem = file.replace(/\.js$/, '');
  const srcPath = resolve(ROOT, file);
  const srcFound = existsSync(srcPath);
  if (!srcFound) console.error(`warning: source file not found: ${srcPath} — groups tagged by its global handle cannot be matched.`);
  const srcText = srcFound ? readFileSync(srcPath, 'utf8') : '';
  const adopted = existsSync(suitePath) ? adoptedGroupTitles(readFileSync(suitePath, 'utf8'), stem, srcText) : [];
  const beforeText = readFileSync(beforeP, 'utf8');
  const afterText = readFileSync(afterP, 'utf8');
  const d = adoptionDelta({ before: parseJournal(beforeText, { keepVerdict: true }), after: parseJournal(afterText), adopted });
  d.torn = { before: tornLines(beforeText), after: tornLines(afterText) };
  /* The drafts file is read BEFORE a row or a block is written, so a refused run leaves nothing. */
  const dd = has('--write') ? draftsDir() : null;
  const df = dd ? join(dd, `${file}.drafts.js`) : null;
  const dfText = df && existsSync(df) ? readFileSync(df, 'utf8') : null;
  const fault = dfText === null ? null : blockFault(dfText);
  if (fault) {
    console.error(`refusing: ${df}: ${fault}. A write would remove the draft text between the marks. Repair the file by hand first. Nothing was written.`);
    return 2;
  }
  const refusal =
    (samePath(beforeP, afterP) ? `--before and --after name one file (${afterP}), so each term is 0 by construction` : null) ||
    wrongFile(beforeText, file, 'before') ||
    wrongFile(afterText, file, 'after') ||
    (adopted.length ? null : `no mutation-drafts group is tagged "${stem}", so the delta is 0 by construction and not by measurement`) ||
    refusalFor(d);
  if (refusal) {
    console.error(`refusing: ${refusal}. There is no delta to measure.`);
    return exitFor('NOT_RUN', { couldNotLook: true });
  }
  /* SAME BYTES ARE NOT A REFUSAL. A verdict line holds `ms`, a lap DURATION and not a wall time, and
     `lapMs` gives null for it when the lap clock did not start. Two true sweeps of a small journal can
     thus give equal bytes, and a true zero would be refused. The line below says what was seen. */
  if (beforeText === afterText) console.error('warning: the two journals hold the same bytes. If they are copies of one sweep, this delta is no measurement.');
  const stamp = new Date().toISOString().slice(0, 10);
  const row = metricsRow(file, adopted, d, stamp, measurementId(file, beforeText, afterText, adopted));
  if (has('--json')) console.log(JSON.stringify({ row, adopted, torn: d.torn }, null, 2));
  else console.log(deltaBlock(file, adopted, d, stamp));
  if (has('--write')) {
    if (dfText !== null) {
      /* through a temporary file and a rename: a stopped write leaves the old file, never a torn block */
      const tmp = `${df}.tmp-${process.pid}`;
      writeFileSync(tmp, upsertBlock(dfText, deltaBlock(file, adopted, d, stamp)));
      renameSync(tmp, df);
      console.log(`\nwrote the delta beside the drafts: ${df}`);
    } else {
      console.error(`\nwarning: no drafts file at ${df} — block not written (the measurement above still stands).`);
    }
    const ledger = join(dd, 'adoption-delta-metrics.jsonl');
    const add = withRow(existsSync(ledger) ? readFileSync(ledger, 'utf8') : '', row);
    if (add === null) console.log(`the metrics ledger already holds this measurement (${row.id}): ${ledger}`);
    else {
      appendFileSync(ledger, add);
      console.log(`appended the metrics row: ${ledger}`);
    }
  }
  return 0;
}

if (isCliEntry(import.meta.url)) process.exit(main(process.argv.slice(2)));
