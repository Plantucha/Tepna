// Copyright 2026 Michal Planicka
// SPDX-License-Identifier: Apache-2.0
/* ════════════════════════════════════════════════════════════════════════
   tools/handoff-lint.mjs — a handoff holds every field, checked

       node tools/handoff-lint.mjs handoffs/<unit>.md     # exit 1 on an absent field
       node tools/handoff-lint.mjs --all                  # every handoffs/*.md
       node tools/handoff-lint.mjs --all --advisory        # report only, exit 0 (the backlog sweep)
       node tools/handoff-lint.mjs --all --json            # the verdict alone
       node tools/handoff-lint.mjs --selftest
       node tools/handoff-lint.mjs --verdict-sample

   WHY. CLAUDE.md §6 names what a handoff must hold: the unit, the branch, the
   worktree, the stopping point, the next step, the open questions and the
   doc-search query that found the prior work. `handoffs/README.md` states the
   machine form of that list as nine `**field:** value` lines. `tools/unit-launch.sh`
   refuses a file with an absent field AT LAUNCH, so a file nobody launches is
   never read by anything. 182 of the 250 files in `handoffs/` held the words
   "next step" when Kestrel sized this unit (board #13432).

   ONE READER. The strict form comes from `parseHandoff` and `FIELDS` in
   `tools/unit-start.mjs`, which is the reader the launcher's own path uses. This
   tool imports it and adds no second parser for the same shape. A tool that
   re-spelled the field form would pass files the launcher refuses.

   TWO RULES, AND ONLY ONE DECIDES.
     · `absent-field` — the field is in neither the strict form nor the prose
       form. The reader cannot answer the question at all, so this is the defect,
       and an armed run exits 1 on it.
     · `loose-field` — the field is there in prose, as `- Unit: XCF-1`, and not as
       `**unit:** …`. A human reads it and the launcher does not. It is COUNTED and
       printed, and it never decides the verdict, because the backlog carries
       hundreds of them and nobody has been asked to convert them.

   The prose readers are deliberately generous. A checker that flags a field a
   reader can plainly see teaches people to ignore it (the lesson `ste-lint` paid
   for in its own skip list).

   NOT A GATE. The owner approved the tool, not an armed context. Wiring it as a
   required gate is a separate decision after the sweep (Kestrel, board #13432 §5).

   JUDGE-ROOT READING. This tool judges no tree. Its one child asks `git rev-parse`
   at the tool root for the commit that produced the verdict, which is right in the
   checkout of the tool itself, and `tools/write-root-adoption.json` carries the row.
   ════════════════════════════════════════════════════════════════════════ */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { basename, dirname, join, relative } from 'node:path';
import { isCliEntry, positionalArgs, refuseUnknownArgvOrExit } from './argv-guard.mjs';
import { FIELDS, parseHandoff } from './unit-start.mjs';

const Verdict = createRequire(import.meta.url)('../verdict.js');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** The §6 open-questions section. The launcher does not read it; the session does, so it is
    checked here beside the nine machine fields and never inside `FIELDS`. */
export const OPEN_FIELD = 'open-questions';
export const ALL_FIELDS = [...FIELDS, OPEN_FIELD];

/** `handoffs/README.md` documents the directory. It is not a handoff. */
export const NOT_A_HANDOFF = ['README.md'];

/** The prose form of each field, for a file written before the machine form existed. */
export const LOOSE = {
  state: /\b(?:state|status)\b\s*\**\s*[:·—]/im,
  unit: /\bunit\b\s*\**\s*[:·—]|^#+\s*(?:handoff|unit)\b/im,
  bird: /\b(?:bird|session|fleet-session)\b\s*\**\s*[:·—]/im,
  branch: /\bbranch(?:es)?\b/i,
  worktree: /\bworktree\b/i,
  'doc-search': /doc-search|^[\s\->*]*\**\s*rule 0\b/im,
  'stopping-point': /stopping[\s-]point|where (?:i|we) stopped|\bstopped\b|\bnot started\b/i,
  'next-step': /next[\s-]steps?\b|^#+\s*next\b/im,
  'done-when': /done[\s-]when|\bacceptance\b|\bdone\b\s*\**\s*[:·—]/im,
  [OPEN_FIELD]: /open questions?\b/i
};

/* ── pure core ──────────────────────────────────────────────────────────────── */

/** Fenced code is not prose. A field named only inside a fence is not a field. */
export function stripFences(text) {
  return String(text || '').replace(/^```[\s\S]*?^```/gm, '');
}

/**
 * One file, read twice: the launcher's own strict reader, then the prose reader.
 * @returns {{ strict: string[], loose: string[], absent: string[], findings: object[] }}
 */
export function readFields(text) {
  const src = stripFences(text);
  const { fields } = parseHandoff(src);
  const open = /^#+\s*open questions\b/im.test(src);
  const strict = [];
  const loose = [];
  const absent = [];
  for (const f of ALL_FIELDS) {
    const hard = f === OPEN_FIELD ? open : Boolean(fields[f]);
    if (hard) strict.push(f);
    else if (LOOSE[f].test(src)) loose.push(f);
    else absent.push(f);
  }
  const findings = [
    ...absent.map((f) => ({ field: f, rule: 'absent-field', detail: `§6 names it and the file holds it in no form` })),
    ...loose.map((f) => ({ field: f, rule: 'loose-field', detail: `prose only — the launcher reads \`**${f}:**\` and finds nothing` }))
  ];
  return { strict, loose, absent, findings };
}

/** Every handoff of a directory, in name order. The README is excluded, and the count says so. */
export function handoffFiles(dir) {
  if (!existsSync(dir)) return { files: [], excluded: 0 };
  const all = readdirSync(dir)
    .filter((n) => n.endsWith('.md'))
    .sort();
  const files = all.filter((n) => !NOT_A_HANDOFF.includes(n));
  return { files: files.map((n) => join(dir, n)), excluded: all.length - files.length };
}

function gitCommit() {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
}

/**
 * §🧾 One object. `checked + excluded = eligible`. The criterion counts the ABSENT fields only:
 * a prose field is reported and never decides, so a PASS over loose hits names them in its reason.
 */
export function verdictFor(label, reports, { advisory = false, excluded = 0 } = {}) {
  const checked = reports.length;
  let absent = 0;
  let loose = 0;
  const worst = [];
  for (const r of reports) {
    absent += r.absent.length;
    loose += r.loose.length;
    if (r.absent.length) worst.push(`${r.target} (${r.absent.join(', ')})`);
  }
  const looseNote = loose ? `; ${loose} prose field(s) over ${reports.filter((r) => r.loose.length).length} file(s), which never decide` : '';
  let status = 'PASS';
  let reason = loose ? `no absent field${looseNote}` : null;
  if (advisory) {
    status = 'NOT_APPLICABLE';
    reason = `advisory — ${absent} absent field(s) over ${checked} file(s); the rule is not armed on this run (--advisory)${looseNote}`;
  } else if (checked === 0) {
    status = 'NOT_RUN';
    reason = excluded ? `no handoff examined — all ${excluded} file(s) are directory documents` : 'no handoff examined';
  } else if (absent) {
    status = 'FAIL';
    reason = `${absent} absent field(s) over ${worst.length} of ${checked} file(s): ${worst.slice(0, 5).join('; ')}${worst.length > 5 ? `; and ${worst.length - 5} more` : ''}${looseNote}`;
  }
  return Verdict.make({
    gate: 'handoff-lint',
    scope: 'internal',
    status,
    population: { checked, eligible: checked + excluded, excluded },
    criterion: { name: 'absent_fields', threshold: 0, unit: 'fields', direction: 'lte' },
    result: { target: label, absent, loose, files: checked, byRule: { 'absent-field': absent, 'loose-field': loose } },
    evidence: ['tools/handoff-lint.mjs', 'tools/unit-start.mjs', 'handoffs/README.md'],
    reason,
    producedBy: { tool: 'tools/handoff-lint.mjs', commit: gitCommit() }
  });
}

/* ── CLI ────────────────────────────────────────────────────────────────────── */

function reportOne(path) {
  const r = readFields(readFileSync(path, 'utf8'));
  return { target: relative(ROOT, path) || path, ...r };
}

function main() {
  const argv = process.argv.slice(2);
  refuseUnknownArgvOrExit(argv, { boolean: ['--all', '--advisory', '--json', '--selftest', '--verdict-sample'], positional: true }, { tool: 'handoff-lint' });
  const pos = positionalArgs(argv);
  const all = argv.includes('--all');
  if (!all && pos.length === 0) {
    console.error('usage: node tools/handoff-lint.mjs <handoffs/unit.md> | --all [--advisory] [--json]');
    process.exit(2);
  }
  let targets = pos;
  let excluded = 0;
  if (all) {
    const found = handoffFiles(join(ROOT, 'handoffs'));
    targets = found.files;
    excluded = found.excluded;
  } else {
    /* A DIRECTORY DOCUMENT IS NOT A HANDOFF, whoever names it. `--all` excludes `README.md` by
       name, and a hand-typed path reached the field readers and reported ten prose fields over a
       file that holds none. The two paths now exclude the same set. */
    const keep = targets.filter((t) => !NOT_A_HANDOFF.includes(basename(t)));
    excluded = targets.length - keep.length;
    targets = keep;
  }
  /* AN ABSENT PATH IS A REFUSAL, not a stack trace. Many handoffs are untracked, so a path that
     reads in one checkout is absent in a worktree, and `readFileSync` threw ENOENT at the reader. */
  const gone = targets.filter((t) => !existsSync(t));
  if (gone.length) {
    console.error(`✗ handoff-lint: no such file: ${gone.join(' ')}`);
    console.error('  nothing was read and nothing was written.');
    process.exit(2);
  }
  const reports = targets.map(reportOne);
  /* THE LABEL NAMES WHAT WAS ASKED FOR, not what survived the exclusion: an all-excluded run
     printed an empty target and told the reader nothing. */
  const v = verdictFor(all ? 'handoffs/*.md' : pos.join(' '), reports, { advisory: argv.includes('--advisory'), excluded });
  console.log(JSON.stringify(v));
  if (!argv.includes('--json')) {
    /* The loose count prints BESIDE the absent count. A reader who sees "0 absent field(s)" alone
       reads a clean backlog, and the prose files are the backlog. */
    console.log(
      `\n▸ ${v.result.target}: ${v.result.absent} absent field(s) and ${v.result.loose} prose field(s) over ${v.result.files} handoff(s)${excluded ? `, ${excluded} directory document(s) not examined` : ''}`
    );
    /* A PER-FIELD TALLY, because a sweep over hundreds of files is unreadable file by file, and the
       question a reader asks first is which FIELD the corpus is missing. */
    const byField = {};
    /* §∅ A COUNTER STARTS AT ONE, and `(byField[f] || 0) + 1` reads as an absent count fabricated as
       zero. The first sighting of a field writes 1, and every later one adds to a count that exists. */
    for (const r of reports) for (const f of r.absent) byField[f] = Object.hasOwn(byField, f) ? byField[f] + 1 : 1;
    for (const f of ALL_FIELDS) if (byField[f]) console.log(`   ${String(byField[f]).padStart(5)}  absent  ${f}`);
    for (const r of reports) {
      if (!r.absent.length && !r.loose.length) continue;
      const bits = [r.absent.length ? `absent: ${r.absent.join(', ')}` : null, r.loose.length ? `prose: ${r.loose.join(', ')}` : null].filter(Boolean);
      console.log(`   ${r.target} — ${bits.join(' · ')}`);
    }
  }
  process.exit(!argv.includes('--advisory') && v.result.absent ? 1 : 0);
}

const DIRECT = isCliEntry(import.meta.url);

if (DIRECT && process.argv.includes('--verdict-sample')) {
  const v = verdictFor('<sample>', []);
  v.status = 'NOT_RUN';
  v.result = null;
  v.reason = 'sample only — this invocation read no file';
  console.log(JSON.stringify(v, null, 2));
  process.exit(0);
}

if (DIRECT && process.argv.includes('--selftest')) {
  let ran = 0;
  let bad = 0;
  const ck = (name, got, want) => {
    ran++;
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) {
      bad++;
      console.log(`  ✗ ${name}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`);
    }
  };

  /** A synthetic handoff in the machine form, with every field. */
  const full = `${FIELDS.map((k) => `**${k}:** v-${k}`).join('\n')}\n\n## Open questions\n- none\n`;
  ck('a handoff in the machine form holds all ten fields', readFields(full).absent, []);
  ck('…and none of them reads as prose only', readFields(full).loose, []);
  ck('…and its verdict is PASS', verdictFor('x', [{ target: 'x', ...readFields(full) }]).status, 'PASS');
  ck('…with no reason, because nothing is owed', verdictFor('x', [{ target: 'x', ...readFields(full) }]).reason, null);

  /* ONE LEG PER FIELD. The absent set must name the field that was cut and nothing else, so a
     reader of a red knows which line to write. A single leg over one cut field would pass a tool
     that reports every field as absent. */
  for (const f of ALL_FIELDS) {
    const cut =
      f === OPEN_FIELD
        ? FIELDS.map((k) => `**${k}:** v-${k}`).join('\n')
        : `${FIELDS.filter((k) => k !== f)
            .map((k) => `**${k}:** v-${k}`)
            .join('\n')}\n\n## Open questions\n- none\n`;
    const r = readFields(cut);
    /* The prose readers are generous, so a cut field can still answer in prose from a NEIGHBOUR
       line: `**branch:** v-branch` holds the word "branch". The leg asserts the field left the
       STRICT set, and that the tool names it in exactly one of the two rules. */
    ck(`a handoff without \`${f}\` loses it from the strict set`, r.strict.includes(f), false);
    ck(`…and names \`${f}\` in exactly one rule`, r.findings.filter((x) => x.field === f).length, 1);
  }

  const bare = 'A note with no field at all.\n';
  ck('a note with no field reports every field absent', readFields(bare).absent.length, ALL_FIELDS.length);
  ck('…and its verdict is FAIL', verdictFor('x', [{ target: 'x', ...readFields(bare) }]).status, 'FAIL');
  ck('…and the FAIL names the count and the file', verdictFor('x', [{ target: 'x', ...readFields(bare) }]).reason.startsWith('10 absent field(s) over 1 of 1 file(s): x ('), true);

  /* THE PROSE FORM NEVER DECIDES. This is the whole backlog, and a tool that failed on it would
     be turned off on the first sweep. */
  const prose =
    '# Handoff: X-1\n\n- Unit: X-1. Bird: magpie. State: RUNNING.\n- Branch `claude/x1-mgp`, worktree `/srv/data/wt/wt-x1-mgp`.\n- Stopping point: nothing started.\n- Next step: read the file.\n- Done when: the gate passes.\n- `doc-search`: "the thing".\n\n## Open questions\n- none\n';
  const pr = readFields(prose);
  ck('a prose handoff holds no field in the strict form', pr.strict, [OPEN_FIELD]);
  ck('…and the nine fields read as prose', pr.loose.length, 9);
  ck('…so nothing is absent', pr.absent, []);
  ck('…and the verdict is PASS, not FAIL', verdictFor('x', [{ target: 'x', ...pr }]).status, 'PASS');
  ck('…and the PASS names the prose count', verdictFor('x', [{ target: 'x', ...pr }]).reason, 'no absent field; 9 prose field(s) over 1 file(s), which never decide');

  /* A FENCE IS NOT PROSE. A README that shows the field shape inside a code block holds no field. */
  const fenced = '# Not a handoff\n\n```\n**unit:** v\n**branch:** v\n```\n';
  ck('a field inside a fence is not a field', readFields(fenced).strict, []);

  /* §🧾 THE REFUSALS. A PASS over nothing examined is the invalid object. */
  ck('no file examined is NOT_RUN, never PASS', verdictFor('x', []).status, 'NOT_RUN');
  ck('…and the excluded count rides the reason', verdictFor('x', [], { excluded: 1 }).reason, 'no handoff examined — all 1 file(s) are directory documents');
  ck('--advisory is NOT_APPLICABLE, never PASS over findings', verdictFor('x', [{ target: 'x', ...readFields(bare) }], { advisory: true }).status, 'NOT_APPLICABLE');
  ck('…and it carries the absent count', verdictFor('x', [{ target: 'x', ...readFields(bare) }], { advisory: true }).reason.startsWith('advisory — 10 absent field(s) over 1 file(s)'), true);
  ck('the population arithmetic holds', verdictFor('x', [{ target: 'x', ...readFields(full) }], { excluded: 1 }).population, { checked: 1, eligible: 2, excluded: 1 });

  /* The README is excluded BY NAME, and the count reports it. A silent skip is a smaller population
     reported as the whole one. */
  const found = handoffFiles(join(ROOT, 'handoffs'));
  ck('the README is not examined as a handoff', found.excluded, 1);
  ck(
    '…and no examined path is the README',
    found.files.some((p) => p.endsWith('/README.md')),
    false
  );

  console.log(bad ? `  ✗ ${bad} of ${ran} selftests failed` : `  all ${ran} selftests passed`);
  process.exit(bad ? 1 : 0);
}

if (DIRECT && !process.argv.includes('--selftest') && !process.argv.includes('--verdict-sample')) main();
