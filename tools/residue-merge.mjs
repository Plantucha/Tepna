#!/usr/bin/env node
/* Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
 *
 * residue-merge — a git merge driver for `briefs/RESIDUE.md` that APPENDS like `union` and REFUSES to
 * duplicate a row id.
 *
 * ── WHY THIS EXISTS ──────────────────────────────────────────────────────────────────────────────
 * `merge=union` was set on the ledger (2026-09-13) because two PRs each filing a row conflict on the
 * same tail bytes by construction, and every resolution was "keep both sides' rows" with no
 * judgement. That is exactly what union does, and for APPENDS it is right.
 *
 * The ledger has one legal EDIT — closing a row by rewriting its state cell — and a union driver
 * cannot represent an edit. It keeps both sides' lines, so closing a row NEAR THE TAIL (the usual
 * case: recent rows get closed) while another PR appends yields the same id twice, once `OPEN` and
 * once `fixed #N`, with NO conflict raised. Measured on live PRs 2026-09-15: `git merge --no-commit`
 * exits 0, `git merge-tree` emits zero conflict markers, and the tree comes out 160 rows against 158
 * unique keys. It is not a merge you resolve; it is a merge that looks like it worked.
 *
 * ── WHY A DRIVER RATHER THAN DROPPING union ──────────────────────────────────────────────────────
 * Dropping the attribute restores the per-PR conflicts it was added to kill one day earlier (19 of 32
 * commits to main touched this file on the measured day). The driver is the only option that keeps
 * the conflict-free append AND refuses the duplicate.
 *
 * ── ⚠️ IT IS INSTALL-COUPLED, AND THE UNINSTALLED STATE IS THE SAFE ONE ──────────────────────────
 * A custom driver needs `git config merge.residue.driver` per clone, so CLAUDE.md §👥.2b-bis applies:
 * a mechanism that exists in-repo and runs for nobody. What makes it worth building anyway is the
 * FALLBACK, verified in a synthetic repo before a line of this was written:
 *
 *   merge=union,   driver n/a  → exit 0, 0 markers, id duplicated      ← today, SILENT
 *   merge=residue, NOT installed → exit 1, conflict markers, resolve   ← safe
 *   merge=residue, installed     → exit 0, correct merge               ← this file
 *
 * An unconfigured driver name makes git fall back to the built-in 3-way merge, which CONFLICTS on
 * exactly the shape union silently duplicates. So a clone without the driver is noisier than today
 * and strictly safer; a clone with it is both quiet and correct. That asymmetry is the whole argument.
 *
 * Install:  node tools/residue-merge.mjs --install     (writes the two `git config` keys)
 * Selftest: node tools/residue-merge.mjs --selftest    (no git, no network, touches nothing)
 * Driver:   node tools/residue-merge.mjs %O %A %B      (git calls this; result written to %A)
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { isCliEntry, refuseUnknownArgvOrExit } from './argv-guard.mjs';

/* A residue row is `| <id> | ... | <state> |` on ONE line. The id is the key; everything else is the
   row's content. Non-row lines (the header, the contract table, prose) are carried verbatim and are
   NOT reordered — a driver that rewrote them would be editing a document it does not understand. */
/* THE PADDING IS NOT THE ROW. The pattern took exactly one space on each side of the key, so a row
   written `|2026-…` or padded to a column read as prose. `merge3` takes prose from OUR side only, so
   THEIR appended row was lost, and their close of a padded row was lost, with exit 0 (Shrike 667).
   `tools/residue-ids.mjs` reads the same row with any padding, so the two readers agree now. */
const ROW = /^\|\s*([0-9]{4}-[0-9]{2}-[0-9]{2}-[a-z0-9-]+)\s*\|/;

export function parse(text) {
  const lines = text.split('\n');
  const rows = new Map(); // id -> line
  const order = []; // entries: {kind:'row', id} | {kind:'lit', text}
  for (const ln of lines) {
    const m = ROW.exec(ln);
    if (m) {
      /* A file that ALREADY contains a duplicate is not something this driver should silently
         collapse — it is the damage, and collapsing it would hide that it happened. Report it. */
      if (rows.has(m[1])) return { dup: m[1] };
      rows.set(m[1], ln);
      order.push({ kind: 'row', id: m[1] });
    } else {
      order.push({ kind: 'lit', text: ln });
    }
  }
  return { rows, order };
}

/* The lines this driver does not read as rows, with blank lines left out: what a side says in prose. */
const prose = (p) => p.order.filter((e) => e.kind === 'lit' && e.text.trim() !== '').map((e) => e.text);
const sameLines = (x, y) => x.length === y.length && x.every((t, i) => t === y[i]);

/* Three-way merge over ROW IDS rather than over lines. That is the whole trick: a state-cell close and
   a tail append are disjoint at the level of rows and overlapping at the level of bytes, which is why
   a byte-oriented driver (union, or plain 3-way) cannot get both right at once. */
export function merge3(oText, aText, bText) {
  const O = parse(oText),
    A = parse(aText),
    B = parse(bText);
  for (const [side, p] of [
    ['ancestor', O],
    ['ours', A],
    ['theirs', B]
  ])
    if (p.dup) return { conflict: `the ${side} side already contains a duplicated id: ${p.dup}` };

  const out = [];
  const emitted = new Set();
  const conflicts = [];

  const pick = (id) => {
    const o = O.rows.get(id),
      a = A.rows.get(id),
      b = B.rows.get(id);
    if (a != null && b != null) {
      if (a === b) return a; // both sides agree
      if (o != null && a === o) return b; // only THEY edited it
      if (o != null && b === o) return a; // only WE edited it
      /* Both sides changed the same row differently. That is a real editorial disagreement — two
         sessions closing one row with different PR numbers, say — and inventing a winner here is
         exactly the silent resolution this driver exists to stop. */
      conflicts.push(`${id} — changed on BOTH sides (ours: ${cell(a)} · theirs: ${cell(b)})`);
      return a;
    }
    if (a != null) {
      /* Present for us, absent for them. If it was in the ancestor, THEY deleted it — and rows are
         never deleted by the contract, so that is a conflict rather than an append we can drop. */
      if (o != null) conflicts.push(`${id} — deleted on the other side; ledger rows are never deleted`);
      return a;
    }
    if (o != null) conflicts.push(`${id} — deleted on our side; ledger rows are never deleted`);
    return b;
  };

  /* PROSE IS MERGED THREE WAYS TOO, AS ONE BLOCK. Our prose used to win always, so an edit to the
     header on THEIR side was lost with exit 0. The side that changed it now gives the structure of
     the document. Two different changes are a disagreement, and this driver does not pick a winner. */
  const [op, ap, bp] = [prose(O), prose(A), prose(B)];
  const theirsMoved = !sameLines(op, bp) && !sameLines(ap, bp);
  if (theirsMoved && !sameLines(op, ap)) conflicts.push('the text outside the rows changed on BOTH sides, and the two changes differ');
  const [first, second] = theirsMoved ? [B, A] : [A, B];

  // ONE side's structure carries the document: header, contract table, prose, and its rows in order.
  for (const e of first.order) {
    if (e.kind === 'lit') {
      out.push(e.text);
      continue;
    }
    if (emitted.has(e.id)) continue;
    emitted.add(e.id);
    out.push(pick(e.id));
  }
  /* Then the rows only the OTHER side has, in its own order, appended at the end — which is where the
     ledger grows. `order` is walked rather than `rows` so a row-reordering on that side is preserved. */
  for (const e of second.order) {
    if (e.kind !== 'row' || emitted.has(e.id)) continue;
    emitted.add(e.id);
    // a trailing blank line is normal at EOF; insert before it so the file keeps its shape
    const tail = out.length && out[out.length - 1] === '' ? out.pop() : null;
    out.push(pick(e.id));
    if (tail != null) out.push(tail);
  }
  return conflicts.length ? { conflict: conflicts.join('\n') } : { text: out.join('\n') };
}

const cell = (line) => {
  const m = /\|\s*([^|]*?)\s*\|\s*$/.exec(line);
  return m ? m[1] : '?';
};

function install() {
  const cmd = 'node tools/residue-merge.mjs %O %A %B';
  execFileSync('git', ['config', 'merge.residue.name', 'residue-ledger: append like union, refuse a duplicated id']);
  execFileSync('git', ['config', 'merge.residue.driver', cmd]);
  console.log('✓ installed for THIS clone:\n    merge.residue.driver = ' + cmd);
  console.log('  ⚠️ per-clone by design (CLAUDE.md §👥.2b-bis). A clone WITHOUT it falls back to the');
  console.log('     built-in 3-way merge, which CONFLICTS on the shape union silently duplicates —');
  console.log('     noisier than today and strictly safer, which is why the attribute is safe to ship.');
  return 0;
}

function selftest() {
  let bad = 0;
  const A = (name, cond, detail) => {
    if (cond) console.log('  ✓ ' + name);
    else {
      bad++;
      console.log('  ✗ ' + name + (detail ? '  — ' + detail : ''));
    }
  };
  const L = (...r) => r.join('\n') + '\n';
  const o = L('| 2026-01-01-a | x | OPEN |', '| 2026-01-02-b | y | OPEN |');

  // THE CASE THAT MOTIVATES THE WHOLE FILE: close the tail row while the other side appends.
  const ours = L('| 2026-01-01-a | x | OPEN |', '| 2026-01-02-b | y | fixed #1 |');
  const theirs = L('| 2026-01-01-a | x | OPEN |', '| 2026-01-02-b | y | OPEN |', '| 2026-01-03-c | z | OPEN |');
  const r = merge3(o, ours, theirs);
  A('tail close + concurrent append merges without conflict', !r.conflict, r.conflict);
  const ids = (r.text || '').split('\n').filter((l) => ROW.test(l));
  A('…and the closed id appears EXACTLY ONCE', ids.filter((l) => l.includes('2026-01-02-b')).length === 1, JSON.stringify(ids));
  A('…keeping the CLOSE, not the stale OPEN', /2026-01-02-b \| y \| fixed #1 \|/.test(r.text));
  A('…and their appended row survives', /2026-01-03-c/.test(r.text));
  A('…with all three rows present', ids.length === 3, String(ids.length));

  // The mirror: they close, we append. Must be symmetric.
  const r2 = merge3(o, theirs, ours);
  A('symmetric — they close, we append', !r2.conflict && /fixed #1/.test(r2.text) && /2026-01-03-c/.test(r2.text));

  // A REAL disagreement must NOT be resolved silently.
  const mine = L('| 2026-01-01-a | x | OPEN |', '| 2026-01-02-b | y | fixed #1 |');
  const yours = L('| 2026-01-01-a | x | OPEN |', '| 2026-01-02-b | y | fixed #99 |');
  const r3 = merge3(o, mine, yours);
  A('both sides closing one row DIFFERENTLY is a conflict, not a coin flip', !!r3.conflict, r3.text);
  A('…and the conflict names the id and both states', /2026-01-02-b/.test(r3.conflict) && /fixed #1/.test(r3.conflict) && /fixed #99/.test(r3.conflict), r3.conflict);

  // Deletion is never legal in this ledger.
  const del = L('| 2026-01-01-a | x | OPEN |');
  A('a row deleted on one side is a conflict', !!merge3(o, o, del).conflict);

  // Non-row content is carried, not reordered or dropped.
  const withHdr = L('# Residue', '', '| 2026-01-01-a | x | OPEN |', '| 2026-01-02-b | y | OPEN |');
  const withHdrClose = L('# Residue', '', '| 2026-01-01-a | x | OPEN |', '| 2026-01-02-b | y | fixed #2 |');
  const r4 = merge3(withHdr, withHdrClose, L('# Residue', '', '| 2026-01-01-a | x | OPEN |', '| 2026-01-02-b | y | OPEN |', '| 2026-01-03-c | z | OPEN |'));
  A('the header and blank line are preserved verbatim', (r4.text || '').startsWith('# Residue\n\n'), JSON.stringify((r4.text || '').slice(0, 20)));

  /* A ROW IS A ROW WITH ANY PADDING. Both legs lost the other side's work with no conflict. */
  const tight = merge3(o, o, L('| 2026-01-01-a | x | OPEN |', '| 2026-01-02-b | y | OPEN |', '|2026-01-03-c | z | OPEN |'));
  A('their appended row with no space before the key is kept', !tight.conflict && /2026-01-03-c/.test(tight.text), JSON.stringify(tight));
  const pad = L('| 2026-01-01-a | x | OPEN |', '| 2026-01-02-b   | y | OPEN |');
  const padded = merge3(pad, pad, pad.replace('y | OPEN', 'y | fixed #7'));
  A('their close of a padded row is kept', !padded.conflict && /fixed #7/.test(padded.text), JSON.stringify(padded));

  /* The prose merge alone would save both legs above, so this one needs the row pattern: two sides that
     each append a loosely padded row are two appends, not two edits of one text. */
  for (const [how, mk] of [
    ['before', (k) => `|${k} | z | OPEN |`],
    ['after', (k) => `| ${k}   | z | OPEN |`]
  ]) {
    const two = merge3(o, o + mk('2026-01-03-c') + '\n', o + mk('2026-01-04-d') + '\n');
    A(`two appends with loose padding ${how} the key are both kept`, !two.conflict && /2026-01-03-c/.test(two.text) && /2026-01-04-d/.test(two.text), JSON.stringify(two));
  }

  /* PROSE IS MERGED, NEVER TAKEN FROM OUR SIDE BY DEFAULT. */
  const hdrEdit = merge3(withHdr, withHdrClose, withHdr.replace('# Residue', '# Residue ledger'));
  A('their header edit is kept beside our close', !hdrEdit.conflict && hdrEdit.text.startsWith('# Residue ledger\n') && /fixed #2/.test(hdrEdit.text), JSON.stringify(hdrEdit));
  const oursNew = withHdrClose + '| 2026-01-03-c | z | OPEN |\n';
  const hdrRow = merge3(withHdr, oursNew, withHdr.replace('# Residue', '# Residue ledger'));
  A('…and the row only we appended is kept under their header', !hdrRow.conflict && hdrRow.text.startsWith('# Residue ledger\n') && /2026-01-03-c/.test(hdrRow.text), JSON.stringify(hdrRow));
  const ourHdr = merge3(withHdr, withHdr.replace('# Residue', '# Ours'), withHdr);
  A('our header edit is kept when theirs did not move', !ourHdr.conflict && ourHdr.text.startsWith('# Ours\n'), JSON.stringify(ourHdr));
  A('two different header edits are a conflict', !!merge3(withHdr, withHdr.replace('# Residue', '# Ours'), withHdr.replace('# Residue', '# Theirs')).conflict);
  A('the same header edit on both sides is agreement', !merge3(withHdr, withHdr.replace('# Residue', '# Same'), withHdr.replace('# Residue', '# Same')).conflict);

  // An ALREADY-damaged input must be reported, never silently collapsed — the damage is the finding.
  const dupd = L('| 2026-01-01-a | x | OPEN |', '| 2026-01-01-a | x | fixed #3 |');
  A('an already-duplicated input is REFUSED, not quietly deduped', !!merge3(o, dupd, o).conflict, JSON.stringify(merge3(o, dupd, o)));

  // Identical edits on both sides are agreement, not conflict.
  A('the same close on both sides is agreement', !merge3(o, mine, mine).conflict);

  console.log(bad ? `\nselftest: ${bad} FAILED` : '\nselftest: all green');
  return bad ? 1 : 0;
}

function main(argv) {
  if (argv.includes('--selftest')) return selftest();
  if (argv.includes('--install')) return install();
  const [O, Aa, B] = argv;
  if (!O || !Aa || !B) {
    console.error('usage: residue-merge.mjs %O %A %B   |   --install   |   --selftest');
    return 2;
  }
  /* A SIDE THAT DOES NOT OPEN IS NAMED. The read threw a stack trace over it, at exit 1, which is the
     code of a conflict between two rows. `%A` stays as git wrote it. */
  const text = [];
  for (const [side, p] of [
    ['ancestor', O],
    ['ours', Aa],
    ['theirs', B]
  ]) {
    try {
      text.push(readFileSync(p, 'utf8'));
    } catch (e) {
      console.error(`residue-merge: REFUSING to merge — the ${side} side cannot be read (${e.code || e.message}): ${p}`);
      return 2;
    }
  }
  const r = merge3(text[0], text[1], text[2]);
  if (r.conflict) {
    console.error('residue-merge: REFUSING to merge — this needs a human:\n' + r.conflict);
    return 1; // git marks the path conflicted and leaves %A for the user
  }
  writeFileSync(Aa, r.text);
  return 0;
}

if (isCliEntry(import.meta.url)) {
  /* A DRIVER'S THREE POSITIONS ARE ITS INTERFACE, AND A REFUSAL IS THE SAFE DIRECTION HERE. Row
     2026-10-21-two-tools-take-a-bare-argv-token-as-data-with-no-guard: `const [O, Aa, B] = argv`
     takes git's `%O %A %B` verbatim, so a mistyped `--selftests` became the path `--selftests` and
     `readFileSync` threw over it. `positional: true` keeps the three paths git passes and refuses an
     unknown flag with exit 2. Git reads any nonzero driver exit as a conflict, which is the state
     this file's own fallback table calls safe — never a silent merge.

     THE ENTRY GUARD IS THE OTHER HALF. This line ran at MODULE SCOPE, so importing the exported
     `parse` or `merge3` ran the driver over the importer's arguments and exited its process. Nothing
     imports them today, which is why no gate saw it. */
  refuseUnknownArgvOrExit(process.argv.slice(2), { boolean: ['--selftest', '--install'], positional: true }, { tool: 'residue-merge' });
  process.exit(main(process.argv.slice(2)));
}
