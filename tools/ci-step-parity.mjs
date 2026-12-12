#!/usr/bin/env node
/*
 * ci-step-parity.mjs — the local-gate step against the workflows that run it.
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * A LOCAL GATE STEP THAT NO WORKFLOW RUNS REDS ON EVERY BIRD'S BOX WHILE `main` STAYS GREEN.
 * Residue row `2026-11-09-28-of-the-53-local-gate-steps-run-in-no-ci-workflow`: no `run:` key invokes
 * the aggregate, so each step owes its own workflow line. The two mentions of `npm run check` in
 * `tests.yml` are comments. `tests.yml:206` records the shape in its own words, where #3186 registered
 * a step in `STEPS` alone and no hosted runner ran it.
 *
 * WHAT THIS TOOL DOES, AND WHAT CLOSED THE GAP IT PINNED. The row reserved the remedy, because a
 * closure was held to add blocking work to the branch ruleset. That half of the premise is measured
 * false: `tools/required-contexts.mjs` names the 11 required contexts, and `pr-walker.mjs`'s
 * `classify()` filters every failed and cancelled check through `isReq`, so a NON-required job holds
 * neither the undraft nor Kodiak. So `local-steps.yml` now runs 41 of the 43 steps that ran in no
 * workflow, and this pin drops to 0. The ruleset addition stays the owner's, and nothing here does it.
 * The gap grew from 28 steps on 2026-11-09 to 43 on 2026-11-12, which was the live cost of waiting.
 * This gate still PINS the gap, two-sided, and names every step inside it.
 *
 * HOW A STEP COUNTS AS COVERED. The workflows hold the step's own command, or they hold `npm run
 * <step>`. Nothing else counts, and the direction is deliberate: a workflow that runs the same tool
 * under other flags does not run the step. `verify:browser-gate-selftest` is the measured case, where
 * `no-network.yml` runs `tests/browser-gates.mjs` and never its `--selftest`. Such a step reads
 * uncovered here, and the report names it under `toolRunsUnderOtherFlags`, so the reader sees the
 * difference between a tool nobody runs and a flag nobody runs.
 *
 *   node tools/ci-step-parity.mjs            # check
 *   node tools/ci-step-parity.mjs --json     # the tepna.verdict/1 object alone on stdout
 *   node tools/ci-step-parity.mjs --selftest
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { escapeRe } from './regex-escape-core.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const Verdict = createRequire(import.meta.url)(join(ROOT, 'verdict.js'));

/** The pinned size of the gap, two-sided. A step that lands with no workflow line raises the count and
    reds. A step that gains one lowers it and also reds, because a stale pin hides the next arrival.
    THE ONE HONEST REMEDY FOR A RED IS NOW A WORKFLOW LINE. `local-steps.yml` exists, it is not a
    required context, and a step added to it blocks nobody — so a lander needs no authorization to
    close the gap, and raising this pin is no longer a legitimate second option.
    ⚠️ THE PIN WAS RAISED THREE TIMES ON A FALSE CLAIM, and the correction is the reason it reads 0.
    The raises to 41, 42 and 43 (`verify:paper-references`, `verify:paper-claim-markers`,
    `verify:write-root-adoption`) each said the step "runs inside `npm run check` under CI's `static`
    job exactly as `verify:brief-header-claims` does". Measured 2026-11-12: no workflow `run:` key
    invokes the aggregate, `npm run check` appears in `tests.yml` only inside comments at lines 193,
    213 and 245, the four named tools appear nowhere under `.github/workflows/`, and the anchor
    `verify:brief-header-claims` was itself uncovered. So all three raises excused a real gap with a
    run that never happened. A justification that names a job must name the `run:` key inside it. */
export const UNCOVERED_PIN = 0;

/** A step whose command a workflow may never carry, with the reason. The one member is measured, and the
    arithmetic is `pinGap`'s: an exempt step leaves `counted`, so it does not have to be at 0.
    `exemptNowCovered` reports a member that later gains a line, so an exemption cannot go stale quietly.
      • `test:par` runs the whole suite again under `--jobs=auto`, and `tests.yml`'s `suite` job already
        shards that suite. The flag adds the job split, never an assertion, and `verify:shard-union-logic`
        — which `local-steps.yml` now runs — proves the shards union to the whole suite.
    ⚠️ AN EXEMPTION NEEDS A MEASUREMENT, NOT A PLAUSIBLE REASON. This set briefly held
    `verify:fixture-currency` too, on the reading that no hosted runner holds the captures it needs. A
    control refuted that reading, and `local-steps.yml` records it and carries the step.
    ⚠️ ONE ENVIRONMENT-VARIABLE NAME IN A COMMENT MOVED THIS GATE INTO ANOTHER GATE'S HAZARD SET. The
    paragraph above first named the override that re-points the captures. That token alone satisfied
    `corpus-reads.mjs`'s `corpus-root` rule, which reads RAW text by design, and this tool's
    `readdirSync` over `.github/workflows` then classified it `enumerates` with no population verdict.
    One test group red and `verify-fixtures.mjs` stamped nothing. The vocabulary is generous on purpose,
    so the repair is here: a workflow-parity gate names no capture path, and the measurement lives in
    `local-steps.yml`. Sibling row: `2026-10-21-a-tool-named-in-a-test-comment-reads-as-tested`. */
export const UNCOVERED_EXEMPT = new Set(['test:par']);

const WF_DIR = join('.github', 'workflows');
const PATH_RE = /(?:^|[\s"'])((?:tools|tests|codegen|\.claude\/hooks)\/[A-Za-z0-9._-]+\.(?:mjs|js|sh))/g;

/** The repo paths a step's command drives. Pure, so a plant can hand it any command string. */
export function pathsOf(cmd = '') {
  return [...String(cmd).matchAll(PATH_RE)].map((m) => m[1]);
}

/** A WORKFLOW'S TEXT WITHOUT ITS COMMENTS. A commented line is bytes a runner never executes, and the
    coverage reading is text containment, so every comment in the tree used to credit the step it named.
    `tests.yml` names `npm run check` in three comments (`:193`, `:213`, `:245`), and this file's own
    header records a step that reads covered from a comment alone. The rule is YAML's: a `#` at the start
    of a line, or after whitespace, outside a quoted scalar, opens a comment. A shell comment inside a
    `run:` block has the same shape and is also never executed.
    THE RESIDUAL IS A FALSE UNCOVERED, NEVER A FALSE COVERED. An unquoted `#` inside a real command, as
    in `sed s/#//`, loses the rest of that line, so a step can read uncovered. That direction reds the
    gate and names the step, which a reader can check; the other direction passes a step no runner runs. */
export function stripComments(text) {
  return String(text)
    .split('\n')
    .map((line) => {
      let quote = null;
      for (let i = 0; i < line.length; i += 1) {
        const c = line[i];
        if (quote !== null) {
          if (c === quote && line[i - 1] !== '\\') quote = null;
          continue;
        }
        if (c === '"' || c === "'") {
          quote = c;
          continue;
        }
        if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i);
      }
      return line;
    })
    .join('\n');
}

/** Does this text RUN the command, rather than merely contain it? `includes(command)` credited a longer
    run of the same tool, which the header above says must never count: `node tools/alpha.mjs` is not run
    by `node tools/alpha.mjs --strict`. So the command must END the run line, or end at a shell separator.
    THE TRAILING SIDE ONLY, AND THAT IS MEASURED. A leading boundary reads as the matching repair and it
    is wrong: `format.yml:70` runs the `lint` step as `npx @biomejs/biome ci --no-errors-on-unmatched`,
    where the step's own command begins right after a `/`. A leading `[\\s:;&|(]` class made that step
    UNCOVERED while a runner does run it. A longer PREFIX still runs the command; longer ARGUMENTS make it
    another run. */
export function runsCommand(text, command) {
  const cmd = String(command || '').trim();
  if (cmd.length === 0) return false;
  return new RegExp(`${escapeRe(cmd)}(?=\\s*(?:$|[;&|]))`, 'm').test(String(text));
}

/** The workflow files whose text runs this exact step. Pure over its three inputs, and it strips the
    comments itself, so a caller that hands it raw bytes reads the same answer as the run does. */
export function homesOf(step, cmd, workflows) {
  const alias = new RegExp(`npm run (?:-s )?${escapeRe(step)}(?![\\w:-])`);
  return [...workflows.keys()]
    .filter((f) => {
      const text = stripComments(workflows.get(f));
      return alias.test(text) || runsCommand(text, cmd);
    })
    .sort();
}

/** Every step split into covered and uncovered, with the tool-level reading beside each uncovered one. */
export function coverageOf({ steps, scripts, workflows }) {
  const covered = [];
  const uncovered = [];
  /* ONE STRIP FOR THE WHOLE READ, so the tool-level reading below cannot credit a path named only in a
     comment either. `homesOf` strips again, which changes nothing: the operation is idempotent. */
  const clean = new Map([...workflows.keys()].map((f) => [f, stripComments(workflows.get(f))]));
  for (const step of steps) {
    const cmd = scripts[step];
    const homes = homesOf(step, cmd, clean);
    if (homes.length > 0) {
      covered.push({ step, homes });
      continue;
    }
    const paths = pathsOf(cmd);
    const toolRunsUnderOtherFlags = [...clean.keys()].filter((f) => paths.some((p) => clean.get(f).includes(p))).sort();
    uncovered.push({ step, cmd: cmd ?? null, toolRunsUnderOtherFlags });
  }
  return { covered, uncovered };
}

/** The two ways the pin and the tree drift apart. `overflow` is the incident, and it counts rather than
    names, because `STEPS` carries no arrival order. `shrunk` is a stale pin. */
export function pinGap(uncovered, pin = UNCOVERED_PIN, exempt = UNCOVERED_EXEMPT) {
  const counted = uncovered.filter((u) => !exempt.has(u.step));
  return {
    counted: counted.length,
    overflow: Math.max(0, counted.length - pin),
    shrunk: counted.length < pin,
    exemptNowCovered: [...exempt].filter((s) => !uncovered.some((u) => u.step === s))
  };
}

function readWorkflows(root = ROOT) {
  const dir = join(root, WF_DIR);
  const out = new Map();
  for (const f of readdirSync(dir)
    .filter((n) => n.endsWith('.yml'))
    .sort()) {
    out.set(f, readFileSync(join(dir, f), 'utf8'));
  }
  return out;
}

function headCommit() {
  try {
    return execFileSync('git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

/* THE EXEMPT STEP IS ONE STEP IN THREE PLACES, AND THE THREE DISAGREED. `pinGap` drops it from
   `counted`, so the criterion never judged it, while `population.checked` held it and
   `result.uncoveredSteps` listed it beside steps the gate does judge. A reader counted one uncovered
   step in a PASS that says 0. It is an EXCLUSION now: outside `checked`, outside `uncoveredSteps`, and
   named in `result.exemptSteps` with the rest of the population arithmetic unchanged. */
export function verdictOf({ status, steps, covered, uncovered, gap, reason, exempt = UNCOVERED_EXEMPT }) {
  const exemptPresent = uncovered.filter((u) => exempt.has(u.step)).map((u) => u.step);
  const commit = headCommit();
  const v = Verdict.make({
    gate: 'ci-step-parity',
    status,
    population: { checked: steps - exemptPresent.length, eligible: steps, excluded: exemptPresent.length },
    criterion: { name: 'local_gate_steps_no_workflow_runs', threshold: UNCOVERED_PIN, unit: 'steps', direction: 'eq' },
    /* NOT_RUN examined nothing, and the contract gives it `result: null`. */
    result:
      status === 'NOT_RUN'
        ? null
        : {
            steps,
            covered: covered.length,
            uncovered: gap.counted,
            pin: UNCOVERED_PIN,
            uncoveredSteps: uncovered.filter((u) => !exempt.has(u.step)).map((u) => u.step),
            exemptSteps: exemptPresent,
            toolRunsUnderOtherFlags: uncovered.filter((u) => u.toolRunsUnderOtherFlags.length > 0).map((u) => u.step)
          },
    evidence: ['tools/ci-step-parity.mjs', 'tools/run-check.mjs', 'package.json', WF_DIR],
    reason: reason ?? null,
    /* ∅ A COMMIT NOBODY COULD READ IS NULL WITH ITS REASON. `headCommit` already returns null when
       `git rev-parse` fails, and the contract then demands `commitReason`: without one the validate
       call below THREW, so a run outside a checkout died instead of reporting what it measured. */
    producedBy:
      commit === null
        ? { tool: 'tools/ci-step-parity.mjs', commit: null, commitReason: 'git rev-parse HEAD failed — this run reads a tree that is not a checkout' }
        : { tool: 'tools/ci-step-parity.mjs', commit },
    at: new Date().toISOString()
  });
  const chk = Verdict.validate(v);
  if (!chk.ok) throw new Error(`ci-step-parity produced an invalid verdict: ${chk.errors.join('; ')}`);
  return v;
}

const PLANT_WF = new Map([
  ['a.yml', 'jobs:\n  s:\n    steps:\n      - run: node tools/alpha.mjs --check\n      - run: npm run -s verify:beta\n'],
  ['b.yml', 'jobs:\n  s:\n    steps:\n      - run: node tests/gamma.mjs\n'],
  /* c.yml carries one line per comment-and-boundary shape, so every leg below reads a real file. */
  [
    'c.yml',
    'jobs:\n  s:\n    steps:\n' +
      '      # - run: node tools/comment-only.mjs\n' +
      '      - run: node tools/epsilon.mjs --check --strict\n' +
      '      - run: node tools/zeta.mjs --sep "#"\n' +
      '      - run: node tools/eta.mjs   # npm run verify:theta\n' +
      '      - run: npx @scope/iota ci --flag\n' +
      '      - run: node tools/kappa.mjs && echo done\n'
  ]
]);
const PLANT_SCRIPTS = {
  'verify:alpha': 'node tools/alpha.mjs --check',
  'verify:beta': 'node tools/beta.mjs',
  'verify:gamma-logic': 'node tests/gamma.mjs --selftest',
  'verify:delta': 'node tools/delta.mjs',
  'verify:comment-only': 'node tools/comment-only.mjs',
  'verify:epsilon': 'node tools/epsilon.mjs --check',
  'verify:zeta': 'node tools/zeta.mjs --sep "#"',
  'verify:eta': 'node tools/eta.mjs',
  'verify:theta': 'node tools/theta.mjs',
  'verify:iota': 'iota ci --flag',
  'verify:kappa': 'node tools/kappa.mjs'
};

export function selftest() {
  const fails = [];
  let ran = 0;
  const ok = (name, cond) => {
    ran += 1;
    if (cond !== true) fails.push(name);
  };
  const plant = coverageOf({ steps: Object.keys(PLANT_SCRIPTS), scripts: PLANT_SCRIPTS, workflows: PLANT_WF });
  ok(
    'a step whose exact command a workflow runs reads covered',
    plant.covered.some((c) => c.step === 'verify:alpha')
  );
  ok('the covered step names its workflow', plant.covered.find((c) => c.step === 'verify:alpha')?.homes.join() === 'a.yml');
  ok(
    'the npm alias form counts as a run',
    plant.covered.some((c) => c.step === 'verify:beta')
  );
  ok(
    'a tool run under other flags reads UNCOVERED',
    plant.uncovered.some((u) => u.step === 'verify:gamma-logic')
  );
  ok('and that step names the workflow running its tool', plant.uncovered.find((u) => u.step === 'verify:gamma-logic')?.toolRunsUnderOtherFlags.join() === 'b.yml');
  const delta = plant.uncovered.find((u) => u.step === 'verify:delta');
  ok('the unmentioned step is uncovered', Boolean(delta));
  ok('the unmentioned step names no tool home', delta?.toolRunsUnderOtherFlags.length === 0);
  ok('the two sets partition the steps', plant.covered.length + plant.uncovered.length === Object.keys(PLANT_SCRIPTS).length);

  /* ── THE COMMENT, AND THE BOUNDARY. Both halves of the 506 MAJOR, each with its control. ──────── */
  const isCovered = (step) => plant.covered.some((c) => c.step === step);
  const isUncovered = (step) => plant.uncovered.some((u) => u.step === step);
  ok('a step named ONLY in a commented run line reads UNCOVERED', isUncovered('verify:comment-only'));
  ok('a step named only in a TRAILING comment reads UNCOVERED', isUncovered('verify:theta'));
  ok('CONTROL · the real run line beside that comment still covers its own step', isCovered('verify:eta'));
  ok('CONTROL · a quoted # does not cut the line, so the step stays covered', isCovered('verify:zeta'));
  ok('a bare step whose command a FLAGGED longer run contains reads UNCOVERED', isUncovered('verify:epsilon'));
  ok('CONTROL · a longer PREFIX still runs the command (the measured npx shape)', isCovered('verify:iota'));
  ok('CONTROL · a command that ends at a shell separator counts as run', isCovered('verify:kappa'));
  ok('stripComments · a full-line comment leaves nothing of itself', stripComments('  # - run: node a.mjs').trim() === '');
  ok('stripComments · a real run line is untouched', stripComments('      - run: node a.mjs') === '      - run: node a.mjs');
  ok('stripComments · a # inside a double-quoted scalar survives', stripComments('      - run: node a.mjs --sep "#"').includes('"#"'));
  ok('stripComments · a # inside a single-quoted scalar survives', stripComments("      - run: node a.mjs --sep '#'").includes("'#'"));
  ok('runsCommand · an empty command never matches', runsCommand('run: node a.mjs', '') === false);
  ok('runsCommand · a longer argument list is another run', runsCommand('run: node a.mjs --strict', 'node a.mjs') === false);
  ok('runsCommand · the same command at end of line is a run', runsCommand('run: node a.mjs', 'node a.mjs') === true);
  ok('a step with no script reads uncovered', coverageOf({ steps: ['verify:none'], scripts: {}, workflows: PLANT_WF }).uncovered.length === 1);
  ok('an absent command never matches by emptiness', homesOf('verify:none', '', PLANT_WF).length === 0);
  ok('the alias match is exact, not a prefix', homesOf('verify:bet', 'node tools/x.mjs', PLANT_WF).length === 0);
  ok('pathsOf reads the driven repo path', pathsOf('node tools/alpha.mjs --check').join() === 'tools/alpha.mjs');
  ok('pathsOf reads a hook script', pathsOf('bash .claude/hooks/guard-trailer.test.sh').join() === '.claude/hooks/guard-trailer.test.sh');
  ok('pathsOf reads every path of a chained command', pathsOf('node a/b.mjs && bash tools/c.sh').join() === 'tools/c.sh');
  /* KEYED TO THE PLANT'S OWN POPULATION, never to a typed number: a new plant line above used to red
     these four legs, which says nothing about the pin arithmetic they exist to prove. */
  const nUnc = plant.uncovered.length;
  const g2 = pinGap(plant.uncovered, nUnc);
  ok('a gap at its pin reports no move', g2.overflow === 0 && g2.shrunk === false);
  ok('a grown gap counts the overflow', pinGap(plant.uncovered, nUnc - 1).overflow === 1);
  ok('a shrunk gap reads shrunk', pinGap(plant.uncovered, nUnc + 1).shrunk === true);
  ok('an exemption drops the step from the count', pinGap(plant.uncovered, nUnc - 1, new Set(['verify:delta'])).counted === nUnc - 1);
  ok('an exemption that is now covered reads back', pinGap(plant.uncovered, 2, new Set(['verify:alpha'])).exemptNowCovered.join() === 'verify:alpha');
  const real = realRun();
  ok('the real tree holds at least 40 steps', real.steps.length >= 40);
  ok('the real tree holds at least 10 workflows', real.workflows.size >= 10);
  ok('the real run covers at least 10 steps', real.cov.covered.length >= 10);
  ok('every real step resolves to a command', real.cov.uncovered.filter((u) => u.cmd === null).length <= 1);
  const realVerdict = verdictOf({
    status: 'PASS',
    steps: real.steps.length,
    covered: real.cov.covered,
    uncovered: real.cov.uncovered,
    gap: pinGap(real.cov.uncovered),
    reason: null
  });
  ok('the real verdict validates under verdict.js', Verdict.validate(realVerdict).ok === true);
  const nr = verdictOf({ status: 'NOT_RUN', steps: 0, covered: [], uncovered: [], gap: pinGap([], 0), reason: 'no step' });
  ok('a NOT_RUN verdict carries a null result and validates', nr.result === null && Verdict.validate(nr).ok === true);
  /* THE EXEMPT STEP IS AN EXCLUSION IN EVERY FIELD THAT COUNTS IT. */
  const exemptPlant = verdictOf({
    status: 'PASS',
    steps: 3,
    covered: [
      { step: 'verify:alpha', homes: ['a.yml'] },
      { step: 'verify:beta', homes: ['a.yml'] }
    ],
    uncovered: [{ step: 'verify:exempt', cmd: 'node tools/exempt.mjs', toolRunsUnderOtherFlags: [] }],
    gap: pinGap([{ step: 'verify:exempt', cmd: null, toolRunsUnderOtherFlags: [] }], 0, new Set(['verify:exempt'])),
    reason: null,
    exempt: new Set(['verify:exempt'])
  });
  ok('the exempt step leaves population.checked', exemptPlant.population.checked === 2 && exemptPlant.population.excluded === 1);
  ok('…and leaves result.uncoveredSteps', exemptPlant.result.uncoveredSteps.length === 0);
  ok('…and is named in result.exemptSteps instead', exemptPlant.result.exemptSteps.join() === 'verify:exempt');
  ok('…and the arithmetic still closes', exemptPlant.population.checked + exemptPlant.population.excluded === exemptPlant.population.eligible);
  ok('the population arithmetic closes', realVerdict.population.checked + realVerdict.population.excluded === realVerdict.population.eligible);
  ok('CONTROL: validate rejects a FAIL that carries no reason', Verdict.validate({ ...realVerdict, status: 'FAIL', reason: null }).ok === false);
  ok(
    'CONTROL: a workflow set of one empty file leaves every step uncovered',
    coverageOf({ steps: real.steps, scripts: real.scripts, workflows: new Map([['empty.yml', '']]) }).uncovered.length === real.steps.length
  );
  if (fails.length > 0) {
    console.error(`✗ ci-step-parity selftest — ${fails.length} failed:`);
    for (const f of fails) console.error(`   · ${f}`);
    process.exit(1);
  }
  console.log(`✓ ci-step-parity — all ${ran} selftests passed`);
}

function realRun() {
  const steps = Reflect.get(stepsModule, 'STEPS');
  const scripts = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).scripts || {};
  const workflows = readWorkflows();
  return { steps, scripts, workflows, cov: coverageOf({ steps, scripts, workflows }) };
}

const stepsModule = await import(join(ROOT, 'tools', 'run-check.mjs'));

function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--selftest')) {
    selftest();
    return;
  }
  const json = argv.includes('--json');
  const { steps, cov } = realRun();
  const gap = pinGap(cov.uncovered);
  let status = 'PASS';
  let reason = null;
  if (steps.length === 0) {
    status = 'NOT_RUN';
    reason = 'run-check.mjs exported no step, so this read examined nothing';
  } else if (gap.overflow > 0) {
    status = 'FAIL';
    reason = `${gap.counted} step(s) run in no workflow against a pin of ${UNCOVERED_PIN}, so ${gap.overflow} more than the pin carry no workflow line; read result.uncoveredSteps, then either give the new step a workflow line or raise the pin in tools/ci-step-parity.mjs and say why`;
  } else if (gap.shrunk) {
    status = 'FAIL';
    reason = `${gap.counted} step(s) run in no workflow against a pin of ${UNCOVERED_PIN}; lower the pin in tools/ci-step-parity.mjs`;
  } else if (gap.exemptNowCovered.length > 0) {
    status = 'FAIL';
    reason = `exempt step(s) now run in a workflow: ${gap.exemptNowCovered.join(', ')}`;
  }
  const verdict = verdictOf({ status, steps: steps.length, covered: cov.covered, uncovered: cov.uncovered, gap, reason });
  console.log(JSON.stringify(verdict));
  if (!json) {
    console.log(
      status === 'PASS' ? `✓ ci-step-parity — ${cov.covered.length} of ${steps.length} step(s) run in a workflow, ${gap.counted} at the pin of ${UNCOVERED_PIN}` : `✗ ci-step-parity — ${reason}`
    );
    for (const u of cov.uncovered) {
      const tail = u.toolRunsUnderOtherFlags.length > 0 ? ` (its tool runs in ${u.toolRunsUnderOtherFlags.join(', ')} under other flags)` : '';
      const mark = UNCOVERED_EXEMPT.has(u.step) ? ' [EXEMPT — outside the criterion]' : '';
      console.log(`   · ${u.step}${mark}${tail}`);
    }
  }
  /* 1 IS A DEFECT THIS RUN FOUND; 2 IS A RUN THAT COULD NOT LOOK. Both read 1 before, so a caller
     could not tell a real gap from a read that examined no step at all. */
  if (status !== 'PASS') process.exit(status === 'NOT_RUN' ? 2 : 1);
}

main();
