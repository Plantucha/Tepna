// Copyright 2026 Michal Planicka
// SPDX-License-Identifier: Apache-2.0
/*
 * tools/run-tests-verdict.mjs — Tepna
 *
 * THE TEST RUNNER'S tepna.verdict/1 OBJECT — VERDICT-CONTRACT §3d, the third and largest runner
 * adopter, through the same `aggregateChildren` as run-check (#2827) and selftest-all (#2828).
 * `tests/run-tests.mjs` calls these; the builders live here, pure, so the plants can drive every
 * table row without spending ten minutes of suite, and so the adoption gate (which enumerates
 * `tools/*.mjs`) can read the producer.
 *
 *   A GROUP IS A CHILD; AN ASSERTION IS NOT. The runner's `T.ok` is per assertion; a group's status
 *   is the summary of its assertions (provenance `assertions` — a structured read the runner vouches
 *   for): any failing assertion ⇒ FAIL · ≥ 1 pass and none failing ⇒ PASS · only declared skips ⇒
 *   NOT_APPLICABLE (the corpus that leg needs is absent on this tree — checked, not binding, never
 *   green evidence) · no assertions at all ⇒ UNKNOWN (an empty group decided nothing).
 *   A DECLARED EXCLUSION (`--group=`, `--shard=i/N`) ⇒ `filtered: true` with the consumer rule: a
 *   filtered PASS is NOT the gate.
 *   THE SKIP BUDGET is the runner's one criterion of its own: an UNDECLARED skip is FAIL by name
 *   (tests/expected-skips.json — shrinking the gate must be a reviewable act).
 *   THE UNION over `--jobs=N` aggregates the SHARD OBJECTS: a shard that died without a parseable
 *   object is an undeclared NOT_RUN child, so the union is UNKNOWN, never a pass over the shards that
 *   finished (CLAUDE.md §4c made structural). The exit code stays for the shell and CI.
 *
 *   node tools/run-tests-verdict.mjs --selftest
 *   node tools/run-tests-verdict.mjs --verdict-sample     the union over three scratch shards, one dead
 */
import { spawn } from 'node:child_process';
import { aggregateChildren, makeVerdict } from './verdict-emit.mjs';
import { isCliEntry } from './argv-guard.mjs';

const CRITERION = {
  name: 'children_failing (a group with a failing assertion ⇒ FAIL; an undeclared skip ⇒ FAIL by the skip budget; a group of declared skips only is NOT_APPLICABLE; a filtered run (--group=, --group-index=, --shard=) is never the gate; a dead shard is an undeclared NOT_RUN ⇒ UNKNOWN)',
  threshold: 0,
  unit: 'failing children',
  direction: 'eq'
};

/* One group → one child. `g.tests` as run-tests.mjs shapes them: { name, pass, skip, detail }. */
export function groupChild(g) {
  const tests = g.tests || [];
  const skip = tests.filter((t) => t.skip).length;
  const pass = tests.filter((t) => t.pass && !t.skip).length;
  const fail = tests.length - pass - skip;
  const status = fail > 0 ? 'FAIL' : pass > 0 ? 'PASS' : skip > 0 ? 'NOT_APPLICABLE' : 'UNKNOWN';
  return { name: g.title, provenance: 'assertions', status, n: { pass, fail, skip } };
}

/* THE EXIT CODE OWED THE OBJECT ONE ARM — residue
   2026-11-08-a-zero-assertion-group-reads-unknown-and-exits-0. The runner's tally counts a failing
   ASSERTION, and a group gutted to an early return emits none, so a group that decided NOTHING read
   UNKNOWN in the object and 0 at the shell. CRITERION above already says it: UNKNOWN is never green.
   §3d warns against an exit code derived from the WHOLE object ("nobody 'fixes' a runner to exit on
   the object and breaks every caller"), and this keeps the warning — every other status reaches the
   shell exactly as before. A DEAD shard needs no arm here: `runForked` already exits 2 on one.
   A child DECIDED when its status is PASS, FAIL or NOT_APPLICABLE. Anything else decided nothing:
   UNKNOWN (a group with no assertions), or an undeclared NOT_RUN — which at the union is a shard that
   selected zero groups, or one that died. Both NOT_RUN arms are held elsewhere today (`runForked`
   exits 2 on a dead shard; a declared filter puts an empty shard in `declaredExcluded`, never here),
   so naming them costs nothing and keeps the arm closed if either path moves.
   Returns { name, status } per undecided child, so the caller can print both. */
const DECIDED = new Set(['PASS', 'FAIL', 'NOT_APPLICABLE']);
export function undecidedChildren(verdict) {
  const kids = (verdict && verdict.result && verdict.result.children) || [];
  return kids.filter((c) => c && !DECIDED.has(c.status)).map((c) => ({ name: c.name, status: c.status || 'NOT_RUN' }));
}

/* THE SKIP BUDGET'S SHARE OF AN EXIT CODE (residue 2026-11-08-the-json-lane-exits-0-on-an-undeclared-skip).
   The human lane adds each undeclared skip to its failure tally. The --json lane counted failing
   assertions and undecided groups only, so it exited 0 over an object that reads FAIL by the skip
   budget. This reads the count from the OBJECT, so a forked run counts the union's sum too.
   An object with no result (`--list`, or a run that ran nothing) carries no skip to count. */
export function undeclaredSkipCount(verdict) {
  const n = verdict && verdict.result ? verdict.result.skipViolations : null;
  return typeof n === 'number' && n > 0 ? n : 0;
}

/* THE LATE DECLARATION'S SHARE OF AN EXIT CODE (residue
   2026-11-08-a-group-declared-only-at-execution-is-dropped-by-every-shard). Read off the OBJECT for
   the reason the skip count is: the human lane adds each finding to its tally, so a lane that counts
   assertions alone would exit 0 over an object that reads FAIL. A forked run's union sums its shards'
   counts, so this reads the union too. An object with no result carries no finding to count. */
export function lateDeclarationCount(verdict) {
  const n = verdict && verdict.result ? verdict.result.lateDeclarations : null;
  return typeof n === 'number' && n > 0 ? n : 0;
}

/* The object for ONE process — a full serial run, a --group= run, or one shard's run. */
/* `--first-folder-only` (board #32613): the runner looked for its inputs in one folder. A green run can
   then hold fewer checks than the gate, so the object carries the count and the rule. */
const FIRST_FOLDER_RULE = 'a PASS with inputs.firstFolderOnly is NOT the gate — the runner looked for its inputs in one folder only';
export function firstFolderLine(verdict, folder) {
  const n = verdict && verdict.result && verdict.result.inputs;
  const head = 'FIRST FOLDER ONLY — not the full gate: ';
  if (!n) return head + 'the number of absent inputs is unknown, because the run gave no result.';
  if (!n.looked) return head + 'the groups of this run looked for no input.';
  return head + `${n.absent} of ${n.looked} inputs are absent in ${folder}.`;
}

export function suiteVerdict(
  { groups, totalGroups, groupFilter = null, groupIndices = null, shard = null, skipViolations = [], lateViolations = [], inputs = null },
  { commit, commitReason, at } = {}
) {
  const children = groups.map(groupChild);
  const total = Number.isInteger(totalGroups) ? totalGroups : groups.length;
  /* `--group-index=` IS A DECLARED EXCLUSION TOO (residue
     2026-11-02-the-failing-group-rerun-line-cannot-rerun-a-third-of-the-groups). It was neither a
     filter nor a shard here, so an index-selected run reported `checked: 1` against `eligible: 867`
     with `excluded: 0` — `validate` rejects that equality and the runner THREW instead of reporting.
     Measured: `--group-index=705` exited 1 with "population must satisfy checked + excluded =
     eligible". The failure footer now prints that flag, so the address has to answer. */
  const idx = groupIndices && groupIndices.length ? [...groupIndices] : null;
  const excludedBy = groupFilter ? `--group=${groupFilter}` : idx ? `--group-index=${idx.join(',')}` : shard ? `--shard=${shard}` : null;
  const agg = aggregateChildren(children, { eligible: total, declaredExcluded: excludedBy ? Math.max(0, total - groups.length) : 0, excludedBy });
  let { status, reason, result } = agg;
  const assertions = children.reduce((a, c) => ({ pass: a.pass + c.n.pass, fail: a.fail + c.n.fail, skip: a.skip + c.n.skip }), { pass: 0, fail: 0, skip: 0 });
  if (result)
    result = {
      ...result,
      assertions,
      skipViolations: skipViolations.length,
      lateDeclarations: lateViolations.length,
      shard,
      groupFilter,
      groupIndices: idx,
      ...(inputs ? { inputs: { firstFolderOnly: true, looked: inputs.looked, absent: inputs.absent } } : {}),
      children: result.children.map((c, i) => ({ ...c, n: children[i].n }))
    };
  if (inputs && status === 'PASS' && !result.consumerRule) result.consumerRule = FIRST_FOLDER_RULE;
  /* THE SKIP BUDGET — the runner's own pre-stated criterion. */
  if (skipViolations.length && status !== 'FAIL') {
    status = 'FAIL';
    reason =
      `${skipViolations.length} UNDECLARED skip(s) — the gate shrank without a declaration in tests/expected-skips.json: ${skipViolations
        .slice(0, 5)
        .map((v) => `[${v.group}] ${v.test}`)
        .join('; ')}${skipViolations.length > 5 ? '; …' : ''}` + (agg.reason ? `; also ${agg.reason}` : '');
  }
  /* THE SHARD-BLIND GROUP — the same shape of pre-stated criterion, and it outranks nothing: a run
     already FAILing keeps its reason, because an assertion failure is the louder answer. */
  if (lateViolations.length && status !== 'FAIL') {
    status = 'FAIL';
    reason =
      `${lateViolations.length} late-declaration finding(s) — a group the --list inventory cannot see runs in NO shard: ${lateViolations.slice(0, 2).join('; ')}${lateViolations.length > 2 ? '; …' : ''}` +
      (agg.reason ? `; also ${agg.reason}` : '');
  }
  return makeVerdict({
    gate: 'run-tests',
    status,
    population: agg.population,
    criterion: CRITERION,
    result,
    evidence: ['tests/dex-tests.js', 'tests/expected-skips.json', 'tests/shard-plan.mjs', ...(shard ? ['tests/group-timings.json'] : [])],
    reason,
    tool: 'tools/run-tests-verdict.mjs',
    commit,
    commitReason,
    at
  });
}

/* The UNION over N forked shards. shards: [{ i, code, verdict | null }] — `verdict` is the shard's own
   object read from its --json payload, null when the shard produced none (died, or unparseable). */
export function unionVerdict(shards, jobs, { groupFilter = null, commit, commitReason, at } = {}) {
  /* A live shard whose object is NOT_RUN because a --group= passed through left it NO groups is a
     DECLARED exclusion (the filter), not a dead shard — it answered; the answer was "nothing of mine
     matched". Without a filter a NOT_RUN shard object stays a NOT_RUN child (something else emptied it). */
  const declared = [];
  const children = [];
  for (const s of shards) {
    const name = `shard ${s.i}/${jobs}`;
    if (!s.verdict || !s.verdict.status) children.push({ name, provenance: 'not-run', code: s.code });
    else if (s.verdict.status === 'NOT_RUN' && groupFilter) declared.push(name);
    else children.push({ name, provenance: 'object', status: s.verdict.status });
  }
  const agg = aggregateChildren(children, { eligible: jobs, declaredExcluded: declared, excludedBy: declared.length ? `--group=${groupFilter}` : null });
  let { result } = agg;
  const live = shards.filter((s) => s.verdict && s.verdict.result);
  if (result) {
    const sum = (k) => live.reduce((a, s) => a + ((s.verdict.result.assertions || {})[k] || 0), 0);
    result = {
      ...result,
      jobs,
      groups: live.reduce((a, s) => a + (s.verdict.population.checked || 0), 0),
      assertions: { pass: sum('pass'), fail: sum('fail'), skip: sum('skip') },
      skipViolations: live.reduce((a, s) => a + (s.verdict.result.skipViolations || 0), 0),
      lateDeclarations: live.reduce((a, s) => a + (s.verdict.result.lateDeclarations || 0), 0)
    };
    /* Each shard reads the whole input table or none of it, so the union is the largest count, not a sum. */
    const inp = live.map((s) => s.verdict.result.inputs).filter(Boolean);
    if (inp.length) {
      result.inputs = { firstFolderOnly: true, looked: Math.max(...inp.map((n) => n.looked)), absent: Math.max(...inp.map((n) => n.absent)) };
      if (agg.status === 'PASS') result.consumerRule = FIRST_FOLDER_RULE;
    }
    /* a --group= passed through to every shard filters the union too; say so at this level. A shard's
       own `--shard=i/N` exclusion is NOT a filter here — the union is exactly what resolves it. */
    const f = live.find((s) => s.verdict.result && s.verdict.result.filtered && /^--group=/.test(s.verdict.result.excludedBy || ''));
    if (f && !result.filtered) {
      result.filtered = true;
      result.excludedBy = f.verdict.result.excludedBy;
      if (agg.status === 'PASS') result.consumerRule = 'a filtered PASS is NOT the gate — the CI summary and any merge decision must not read it as the full run (§3d)';
    }
  }
  return makeVerdict({
    gate: 'run-tests',
    status: agg.status,
    population: agg.population,
    criterion: CRITERION,
    result,
    evidence: ['tests/dex-tests.js', 'tests/shard-plan.mjs', 'tests/verify-shard-union.mjs'],
    reason: agg.reason,
    tool: 'tools/run-tests-verdict.mjs',
    commit,
    commitReason,
    at
  });
}

/* Three scratch shards, one dead — §4c made structural: the union is UNKNOWN, never a pass over the
   two that finished. No suite run, no code identity claimed. */
export function verdictSample() {
  const AT = { commit: null, commitReason: '--verdict-sample: three scratch shards, no suite run, no code identity claimed', at: '2026-09-22T00:00:00Z' };
  const G = (title, pass) => ({ title, tests: Array.from({ length: pass }, (_, i) => ({ name: `a${i}`, pass: true, skip: false })) });
  const s1 = suiteVerdict({ groups: [G('scratch:one', 4), G('scratch:two', 3)], totalGroups: 6, shard: '1/3' }, AT);
  const s2 = suiteVerdict({ groups: [G('scratch:three', 5), G('scratch:four', 2)], totalGroups: 6, shard: '2/3' }, AT);
  return unionVerdict(
    [
      { i: 1, code: 0, verdict: s1 },
      { i: 2, code: 0, verdict: s2 },
      { i: 3, code: null, verdict: null }
    ],
    3,
    AT
  );
}

/** Run node on `args` and resolve `{ code, out, err }`, each stream decoded as ONE text.
 * `spawn` has no `encoding` option, so its chunks are Buffers. `out += chunk` decodes each chunk alone, and a
 * character of two or more bytes that falls on a chunk edge becomes U+FFFD. The JSON of a shard then still
 * parses, with a changed test name. `setEncoding` keeps the partial bytes until the next chunk. */
export function captureChild(args) {
  return new Promise((res) => {
    const c = spawn(process.execPath, args);
    let out = '';
    let err = '';
    c.stdout.setEncoding('utf8').on('data', (d) => (out += d));
    c.stderr.setEncoding('utf8').on('data', (d) => (err += d));
    c.on('close', (code) => res({ code, out, err }));
  });
}

async function selftest() {
  let n = 0;
  const eq = (a, b, msg) => {
    n++;
    if (a !== b) {
      console.log(`✗ ${msg}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
      process.exit(1);
    }
    console.log(`✓ ${msg}`);
  };
  const AT = { commit: null, commitReason: 'selftest', at: '2026-09-22T00:00:00Z' };
  const T = (pass, fail = 0, skip = 0) => [
    ...Array.from({ length: pass }, (_, i) => ({ name: `p${i}`, pass: true, skip: false })),
    ...Array.from({ length: fail }, (_, i) => ({ name: `f${i}`, pass: false, skip: false, detail: 'planted' })),
    ...Array.from({ length: skip }, (_, i) => ({ name: `s${i}`, pass: false, skip: true }))
  ];
  const G = (title, ...t) => ({ title, tests: T(...t) });
  /* a group is a child, an assertion is not */
  eq(groupChild(G('g', 3)).status, 'PASS', 'group: 3 passing ⇒ PASS');
  eq(groupChild(G('g', 3, 1)).status, 'FAIL', 'group: one failing assertion ⇒ FAIL');
  eq(groupChild(G('g', 0, 0, 2)).status, 'NOT_APPLICABLE', 'group: only declared skips ⇒ NOT_APPLICABLE');
  eq(groupChild(G('g', 2, 0, 1)).status, 'PASS', 'group: passes with a skip ⇒ PASS (the skip rides in n)');
  eq(groupChild(G('g')).status, 'UNKNOWN', 'group: no assertions ⇒ UNKNOWN (decided nothing)');
  eq(groupChild(G('g', 1)).provenance, 'assertions', 'group child provenance is `assertions`, not object');
  /* one process */
  const full = suiteVerdict({ groups: [G('a', 3), G('b', 4), G('c', 0, 0, 2)], totalGroups: 3 }, AT);
  eq(full.status, 'PASS', '§3d · full run, every group PASS or NOT_APPLICABLE ⇒ PASS');
  eq(JSON.stringify(full.population), JSON.stringify({ checked: 3, eligible: 3, excluded: 0 }), '§3d · population = groups, the skipped-only group is checked');
  eq(full.result.notApplicable, 1, '§3d · NOT_APPLICABLE counted, never green evidence');
  eq(full.result.assertions.pass, 7, '§3d · assertions summed in the result');
  eq(full.result.filtered, false, '§3d control · an unfiltered run is not filtered');
  const red = suiteVerdict({ groups: [G('a', 3), G('b', 2, 1)], totalGroups: 2 }, AT);
  eq(red.status === 'FAIL' && red.result.firstFailure === 'b', true, '§3d plant · a failing group ⇒ FAIL, named');
  const filt = suiteVerdict({ groups: [G('clock', 5)], totalGroups: 640, groupFilter: 'clock' }, AT);
  eq(filt.status, 'PASS', '§3d plant · --group= ⇒ PASS over the smaller checked');
  eq(JSON.stringify(filt.population), JSON.stringify({ checked: 1, eligible: 640, excluded: 639 }), '§3d plant · …population names the 639 groups never asked');
  eq(filt.result.filtered === true && filt.result.excludedBy === '--group=clock', true, '§3d plant · …filtered:true, excludedBy --group=');
  eq(/NOT the gate/.test(filt.result.consumerRule || ''), true, '§3d plant · …carries the consumer rule');
  const sh = suiteVerdict({ groups: [G('a', 1), G('b', 1)], totalGroups: 8, shard: '2/4' }, AT);
  eq(sh.result.filtered === true && sh.result.excludedBy === '--shard=2/4' && sh.population.excluded === 6, true, '§3d plant · a shard is a declared exclusion too');
  const gi = suiteVerdict({ groups: [G('a', 2)], totalGroups: 867, groupIndices: [705] }, AT);
  eq(JSON.stringify(gi.population), JSON.stringify({ checked: 1, eligible: 867, excluded: 866 }), '§3d plant · --group-index= is a declared exclusion, so the equality holds');
  eq(gi.result.filtered === true && gi.result.excludedBy === '--group-index=705', true, '§3d plant · …filtered:true, excludedBy --group-index=');
  eq(JSON.stringify(gi.result.groupIndices), JSON.stringify([705]), '§3d plant · …and the result names the indices it ran');
  eq(
    suiteVerdict({ groups: [G('a', 2)], totalGroups: 1, groupIndices: [] }, AT).result.filtered,
    false,
    '§3d control · an EMPTY index set is no selection (dexShardSelector runs everything), so it is not an exclusion'
  );
  const sv = suiteVerdict({ groups: [G('a', 3)], totalGroups: 1, skipViolations: [{ group: 'a', test: 'x' }] }, AT);
  eq(sv.status === 'FAIL' && /UNDECLARED skip/.test(sv.reason) && /\[a\] x/.test(sv.reason), true, '§3d plant · an undeclared skip ⇒ FAIL by the skip budget, named');
  const unk = suiteVerdict({ groups: [G('a', 3), G('empty')], totalGroups: 2 }, AT);
  eq(unk.status === 'UNKNOWN' && /empty/.test(unk.reason), true, '§3d plant · an empty group ⇒ the run is UNKNOWN (precedence, not a vote)');
  eq(suiteVerdict({ groups: [], totalGroups: 0 }, AT).status, 'NOT_RUN', '§3d plant · no groups ⇒ NOT_RUN');
  /* the union */
  const s1 = suiteVerdict({ groups: [G('a', 4)], totalGroups: 2, shard: '1/2' }, AT);
  const s2 = suiteVerdict({ groups: [G('b', 3)], totalGroups: 2, shard: '2/2' }, AT);
  const u = unionVerdict(
    [
      { i: 1, code: 0, verdict: s1 },
      { i: 2, code: 0, verdict: s2 }
    ],
    2,
    AT
  );
  eq(u.status, 'PASS', '§3d union · two PASS shards ⇒ PASS');
  eq(JSON.stringify(u.population), JSON.stringify({ checked: 2, eligible: 2, excluded: 0 }), '§3d union · population = shards');
  eq(u.result.groups === 2 && u.result.assertions.pass === 7, true, '§3d union · groups and assertions summed across shards');
  eq(u.result.filtered, false, '§3d union · shards are not a filter at the union level');
  const dead = unionVerdict(
    [
      { i: 1, code: 0, verdict: s1 },
      { i: 2, code: null, verdict: null }
    ],
    2,
    AT
  );
  eq(dead.status, 'UNKNOWN', '§3d plant · a DEAD shard ⇒ the union is UNKNOWN, never a pass over the shard that finished (§4c)');
  eq(JSON.stringify(dead.population), JSON.stringify({ checked: 1, eligible: 2, excluded: 1 }), '§3d plant · …the dead shard is an undeclared NOT_RUN, counted excluded');
  eq(/shard 2\/2/.test(dead.reason), true, '§3d plant · …and named');
  /* the first folder only (board #32613) */
  const IN = { looked: 9, absent: 4 };
  const ff = suiteVerdict({ groups: [G('a', 3)], totalGroups: 1, inputs: IN }, AT);
  eq(JSON.stringify(ff.result.inputs), JSON.stringify({ firstFolderOnly: true, looked: 9, absent: 4 }), 'first folder · the object carries the two counts');
  eq(ff.status === 'PASS' && /NOT the gate/.test(ff.result.consumerRule || ''), true, 'first folder · a PASS says that it is not the gate');
  eq(full.result.inputs === undefined && full.result.consumerRule === undefined, true, 'first folder · control: a full run has neither field');
  eq(firstFolderLine(ff, 'F'), 'FIRST FOLDER ONLY — not the full gate: 4 of 9 inputs are absent in F.', 'first folder · the line names both counts and the folder');
  eq(/looked for no input/.test(firstFolderLine(suiteVerdict({ groups: [G('a', 3)], totalGroups: 1, inputs: { looked: 0, absent: 0 } }, AT), 'F')), true, 'first folder · no search is not "0 absent"');
  eq(/unknown/.test(firstFolderLine(null, 'F')), true, 'first folder · no result ⇒ the count is unknown, never 0');
  const ffShard = (i, inputs) => ({ i, code: 0, verdict: suiteVerdict({ groups: [G('s' + i, 1)], totalGroups: 2, shard: i + '/2', inputs }, AT) });
  const ffu = unionVerdict([ffShard(1, { looked: 0, absent: 0 }), ffShard(2, IN)], 2, AT);
  eq(JSON.stringify(ffu.result.inputs), JSON.stringify({ firstFolderOnly: true, looked: 9, absent: 4 }), 'first folder · the union keeps the count of the shard that looked');
  eq(ffu.status === 'PASS' && /NOT the gate/.test(ffu.result.consumerRule || ''), true, 'first folder · the union says that it is not the gate');
  const redU = unionVerdict(
    [
      { i: 1, code: 0, verdict: s1 },
      { i: 2, code: 1, verdict: suiteVerdict({ groups: [G('b', 2, 1)], totalGroups: 2, shard: '2/2' }, AT) }
    ],
    2,
    AT
  );
  eq(redU.status === 'FAIL' && /shard 2\/2/.test(redU.reason), true, '§3d plant · a FAIL shard ⇒ FAIL, even beside a dead one it would outrank');
  const fu = unionVerdict(
    [
      { i: 1, code: 0, verdict: suiteVerdict({ groups: [G('clock', 2)], totalGroups: 640, groupFilter: 'clock', shard: '1/2' }, AT) },
      { i: 2, code: 0, verdict: suiteVerdict({ groups: [], totalGroups: 640, groupFilter: 'clock', shard: '2/2' }, AT) }
    ],
    2,
    AT
  );
  eq(fu.status === 'UNKNOWN' || fu.status === 'PASS', true, '§3d union · a --group= passed through the shards is read (status from the children)');
  eq(fu.result.filtered === true && fu.result.excludedBy === '--group=clock', true, '§3d union · …and the union says it is filtered');
  eq(unionVerdict([], 0, AT).status, 'NOT_RUN', '§3d union · no shards ⇒ NOT_RUN');
  const emptyShard = suiteVerdict({ groups: [], totalGroups: 640, groupFilter: 'clock', shard: '2/2' }, AT);
  eq(emptyShard.status, 'NOT_RUN', '§3d · a shard the filter left empty is NOT_RUN as its own object');
  const fu2 = unionVerdict(
    [
      { i: 1, code: 0, verdict: suiteVerdict({ groups: [G('clock', 2)], totalGroups: 640, groupFilter: 'clock', shard: '1/2' }, AT) },
      { i: 2, code: 0, verdict: emptyShard }
    ],
    2,
    { ...AT, groupFilter: 'clock' }
  );
  eq(
    fu2.status === 'PASS' && JSON.stringify(fu2.population) === JSON.stringify({ checked: 1, eligible: 2, excluded: 1 }) && fu2.result.filtered === true,
    true,
    '§3d plant · …but at the union level, under the same --group=, it is a DECLARED exclusion: PASS over 1/2, filtered'
  );
  const fu3 = unionVerdict(
    [
      { i: 1, code: 0, verdict: suiteVerdict({ groups: [G('clock', 2)], totalGroups: 640, groupFilter: 'clock', shard: '1/2' }, AT) },
      { i: 2, code: 0, verdict: emptyShard }
    ],
    2,
    AT
  );
  eq(fu3.status, 'UNKNOWN', '§3d control · the same shards with NO filter known to the union ⇒ UNKNOWN (an empty shard nobody declared)');
  /* the exit arm — residue 2026-11-08-a-zero-assertion-group-reads-unknown-and-exits-0 */
  eq(JSON.stringify(undecidedChildren(unk)), JSON.stringify([{ name: 'empty', status: 'UNKNOWN' }]), 'exit arm plant · an empty group is named as undecided, with its status');
  eq(undecidedChildren(full).length, 0, 'exit arm control · a run whose groups all decided is undecided over nothing');
  eq(
    undecidedChildren(suiteVerdict({ groups: [G('a', 3), G('c', 0, 0, 2)], totalGroups: 2 }, AT)).length,
    0,
    'exit arm control · a DECLARED-skips-only group decided (NOT_APPLICABLE), so it is not undecided'
  );
  eq(undecidedChildren(red).length, 0, 'exit arm control · a FAILING group decided, and the assertion tally already reds it');
  eq(
    JSON.stringify(undecidedChildren(fu3)),
    JSON.stringify([{ name: 'shard 2/2', status: 'NOT_RUN' }]),
    'exit arm plant · a shard that selected ZERO groups under no filter is undecided at the union, named'
  );
  eq(JSON.stringify(undecidedChildren(fu2)), JSON.stringify([]), 'exit arm control · the SAME empty shard under a filter the union knows is a DECLARED exclusion, not an undecided child');
  eq(
    JSON.stringify(undecidedChildren(dead)),
    JSON.stringify([{ name: 'shard 2/2', status: 'NOT_RUN' }]),
    'exit arm plant · a DEAD shard decided nothing too (runForked exits 2 before this arm reads it)'
  );
  eq(undecidedChildren(null).length, 0, 'exit arm control · no object (--list) is not an undecided group');
  eq(undecidedChildren({ status: 'UNKNOWN' }).length, 0, 'exit arm control · an object with no result names no child');
  eq(
    undecidedChildren({ result: { children: [{ name: 'x', status: 'SHORTFALL' }] } }).length,
    1,
    'exit arm plant · any status outside PASS/FAIL/NOT_APPLICABLE is undecided — the set is an allow-list, not a denylist'
  );
  /* the skip arm — residue 2026-11-08-the-json-lane-exits-0-on-an-undeclared-skip */
  eq(undeclaredSkipCount(sv), 1, 'skip arm plant · one undeclared skip in a run with no failing assertion counts 1 toward the exit');
  eq(undeclaredSkipCount(full), 0, 'skip arm control · a run with no undeclared skip counts 0');
  eq(
    undeclaredSkipCount(
      unionVerdict(
        [
          { i: 1, code: 1, verdict: suiteVerdict({ groups: [G('a', 2)], totalGroups: 2, shard: '1/2', skipViolations: [{ group: 'a', test: 'x' }] }, AT) },
          { i: 2, code: 0, verdict: suiteVerdict({ groups: [G('b', 2)], totalGroups: 2, shard: '2/2' }, AT) }
        ],
        2,
        AT
      )
    ),
    1,
    'skip arm plant · a forked run counts the union sum of its shards’ undeclared skips'
  );
  eq(undeclaredSkipCount(null), 0, 'skip arm control · no object (--list) counts no skip');
  eq(undeclaredSkipCount({ status: 'NOT_RUN' }), 0, 'skip arm control · an object with no result counts no skip');
  const sample = verdictSample();
  eq(sample.status === 'UNKNOWN' && sample.population.checked === 2 && sample.producedBy.commit === null, true, '§3d · --verdict-sample: three shards, one dead ⇒ UNKNOWN over 2/3, no commit');
  /* one character over two chunks: the child writes the first byte, waits, then writes the rest */
  const cut = await captureChild([
    '-e',
    "const b = Buffer.from('⊘'); for (const s of [process.stdout, process.stderr]) { s.write(b.subarray(0, 1)); setTimeout(() => s.write(b.subarray(1)), 300); } process.exitCode = 3;"
  ]);
  eq(cut.out, '⊘', 'captureChild · a character cut over two stdout chunks stays one character');
  eq(cut.err, '⊘', 'captureChild · a character cut over two stderr chunks stays one character');
  eq(cut.code, 3, 'captureChild · the exit code of the child is kept');
  console.log(`all ${n} selftests passed`);
}

if (isCliEntry(import.meta.url)) {
  if (process.argv.includes('--selftest')) await selftest();
  else if (process.argv.includes('--verdict-sample')) console.log(JSON.stringify(verdictSample()));
  else {
    console.error('usage: node tools/run-tests-verdict.mjs --selftest | --verdict-sample   (the builders are called by tests/run-tests.mjs)');
    process.exit(2);
  }
}
