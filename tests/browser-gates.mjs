/*
 * tests/browser-gates.mjs — Tepna
 * Copyright 2026 Michal Planicka
 * SPDX-License-Identifier: Apache-2.0
 *
 * Headless-browser CI gate. The Node suite (tests/run-tests.mjs) covers logic;
 * this drives the two BROWSER-only gates a headless runner can't otherwise see:
 *   1. Dex-Test-Suite.html  — full assertion suite + render-coverage (boots all
 *      8 app bundles in iframes, confirms computed values reach the DOM).
 *   2. verify-provenance.html — GATE A: each committed bundle's plain-inline manifestHash
 *      matches BUILD-MANIFEST.json; GATE B: every ledger fixture is reproducible.
 *
 * Detection is by polling the pages' own DOM verdicts — no page edits needed.
 *
 * NOTE on uploads/: it is gitignored (personal data), so on a fresh CI checkout
 * the provenance FIXTURE audit (GATE B) has nothing to scan and passes vacuously;
 * GATE A (all 8 bundles reproducible) is still fully enforced. Locally, with
 * uploads/ present, both gates run. The Dex-Test-Suite gate never needs uploads/.
 *
 * Run: `npm run gates:browser:local` (tools/browser-lane.mjs serves the tree, picks a free port and
 * sets BASE_URL). By hand: BASE_URL=http://127.0.0.1:<a port you serve> node tests/browser-gates.mjs.
 * This file starts NO server, so a bare run reaches whatever holds 8080 — see the ORIGIN PREFLIGHT.
 */
import { readFileSync } from 'node:fs';
import { aggregateChildren, makeVerdict } from '../tools/verdict-emit.mjs';
/* The DECLARED GATE A population, read from the gate module rather than hardcoded: the wait below carried
   a literal 8 against nine declared bundles. One number, one source. */
import { createRequire } from 'node:module';
const ManifestGate = createRequire(import.meta.url)('../manifest-gate.js');
/* The browser realm's skip pins, read from the SAME file the Node lane's allow-list lives in.
   Unreadable or absent ⇒ null, and `auditBrowserSkips` fails on it: a lost pin block must not silently
   re-open the door it closed (`tests/run-tests.mjs` fails closed on the allow-list for one reason). */
const BROWSER_LANE = (() => {
  try {
    return createRequire(import.meta.url)('./expected-skips.json').browserLane || null;
  } catch (_) {
    return null;
  }
})();

/* ── VERDICT-CONTRACT §3d — the five browser legs as ONE object ──────────────────────────────────
   Children = the legs this invocation runs (test-suite · provenance · no-network · night-seal ·
   mobile-viewport), each
   read from its own FAILS delta (provenance `leg`): no failure ⇒ PASS, ≥ 1 ⇒ FAIL, a leg that THREW
   (a crashed renderer, a timeout the leg did not catch) ⇒ UNKNOWN — it decided nothing. NN_ONLY /
   SEAL_ONLY / MOBILE_ONLY select one leg and are DECLARED exclusions ⇒ filtered:true with the consumer rule (the
   no-network workflow runs one leg on purpose; it is that workflow's gate, not this one's). The
   night-seal leg already READS verify-seals' tepna.verdict/1 (`verdictValid`), so this runner is a
   consumer one level up. `--json` prints the object on stdout; the exit code stays. The playwright
   import is DYNAMIC so `--selftest` / `--verdict-sample` run where no browser is installed. */
export const LEGS = ['Dex-Test-Suite.html?full', 'verify-provenance.html', 'no-network.html', 'night-seal (OverDex.html)', 'mobile-viewport (375 px)'];
export function browserGatesVerdict(legs, { selectedBy = null, commit, commitReason, at } = {}) {
  const ran = legs.map((l) => ({
    name: l.name,
    provenance: 'leg',
    status: l.threw ? 'UNKNOWN' : l.fails.length ? 'FAIL' : 'PASS',
    ...(l.threw ? { why: String(l.threw).slice(0, 160) } : l.fails.length ? { why: l.fails[0].split('\n')[0].slice(0, 160) } : {})
  }));
  const missing = LEGS.filter((n) => !legs.some((l) => l.name === n));
  /* a leg not run under a selector is a DECLARED exclusion; without one it is an unplanned NOT_RUN
     child — the aggregation makes the run UNKNOWN, never green (a leg list edited without a selector). */
  const children = selectedBy ? ran : [...ran, ...missing.map((name) => ({ name, provenance: 'not-run' }))];
  const agg = aggregateChildren(children, { eligible: LEGS.length, declaredExcluded: selectedBy ? missing : [], excludedBy: selectedBy });
  let { result } = agg;
  if (result) result = { ...result, fails: legs.reduce((a, l) => a + l.fails.length, 0), children: result.children.map((c, i) => ({ ...c, ...(ran[i] && ran[i].why ? { why: ran[i].why } : {}) })) };
  return makeVerdict({
    gate: 'browser-gates',
    status: agg.status,
    population: agg.population,
    criterion: CRIT,
    result,
    evidence: EV,
    reason: agg.reason,
    tool: 'tests/browser-gates.mjs',
    commit,
    commitReason,
    at
  });
}
const CRIT = {
  name: "legs_failing (each browser leg reads its page's OWN DOM verdict; a leg that threw is UNKNOWN; NN_ONLY / SEAL_ONLY / MOBILE_ONLY are declared exclusions)",
  threshold: 0,
  unit: 'failing legs',
  direction: 'eq'
};
const EV = ['Dex-Test-Suite.html', 'verify-provenance.html', 'no-network.html', 'OverDex.html', 'capture-host/tests/vectors/tepna-seal-1/', 'index.html'];

export function verdictSample() {
  return browserGatesVerdict(
    LEGS.map((name) => ({ name, fails: [], threw: null })),
    { commit: null, commitReason: '--verdict-sample: five scratch legs, no browser launched, no code identity claimed', at: '2026-09-22T00:00:00Z' }
  );
}

/* ── THE BROWSER REALM'S SKIP PINS — residue 2026-11-08-the-browser-lane-has-no-skip-budget ──
   `tests/expected-skips.json` opens with "Every skip the suite emits MUST appear here, or the run
   REDS", and `auditSkips` enforces that in `tests/run-tests.mjs` alone. `Dex-Test-Suite.html` names
   the file nowhere. Muse planted a browser-only skip and this gate stayed green at 189 of 188.

   PINS, NOT A BUDGET (residue 2026-11-30-the-browser-skip-ceiling-sits-at-its-own-census). From
   2026-11-10 the realm had one `budget` number, a ceiling that "may only shrink". It rose ten times
   in nineteen days (190 → 200), each time to meet the next new skip, and on 2026-11-30 it sat at its
   own census of 200: no headroom, and nothing ever paid slack back. Measured that day in a
   corpus-free worktree of `origin/main` at eb12b8971: 200 skips over 182 groups, 0 duplicate
   `group :: test` keys, 86 carrying `Node-lane only` and about 150 that can never run in a browser.
   A count cannot see a swap, and a ceiling that rises to meet each skip measures nothing.

   So every browser skip is PINNED by its `group :: test` key in `browserLane.pins`. The key reads
   no detail, so the 20 reason-in-name skips pin like the rest (the 2026-11-10 objection to per-skip
   entries was `auditSkips` reading `t.detail`; this key does not). Four teeth:

     · an UNPINNED skip reds and names its leg. A new skip adds its own pin line in its own diff,
       so it spends no shared slack and the reviewer sees exactly which leg stood down.
     · a STALE pin (a pinned key that did not skip) reds: the leg now runs, or was renamed, so the
       pin goes. That is the payback a one-sided ceiling never had. `browserLane.corpusPins` holds
       the skips that need a gitignored recording: a checkout WITH the corpus runs them, so a stale
       corpus pin is printed and tolerated. CI carries no corpus, so there every pin skips.
     · `reasonClasses` declares every reason a browser skip may carry; a novel reason reds.
     · `reasonInNameOnly` pins the count of reason-in-name skips and reds the next one.

   Pure, so every arm is planted in the selftest below without a browser. */
export const pinKey = (r) => String(r.group) + ' :: ' + String(r.test);
export function auditBrowserSkips(census, cfg) {
  if (!census) return ['the browser skip census is unreadable (ALL_GROUPS absent) — this audit examined NOTHING, so it cannot pass'];
  const c = cfg || {};
  if (!Array.isArray(c.pins) || !Array.isArray(c.corpusPins) || !Array.isArray(c.reasonClasses) || typeof c.reasonInNameOnly !== 'number') {
    return [
      'tests/expected-skips.json carries no readable `browserLane` pin block — the browser realm would run with no skip audit at all, which is the state residue 2026-11-08-the-browser-lane-has-no-skip-budget logged'
    ];
  }
  const rows = census.rows || [];
  /* The reason is the detail, or the test NAME when the leg passed no detail — the 20 above. */
  const reasonOf = (r) => (String(r.detail || '').trim() ? String(r.detail) : String(r.test || ''));
  const named = (list) =>
    list
      .slice(0, 4)
      /* Print the KEY the pin block matches (`pinKey`), whole, so it can be pasted. The reason
         rides after it. This printed `group :: reason`, which is no key when a skip passes a
         detail: Heron pasted three of them and the next run red twice (board #10911). */
      .map((r) => pinKey(r) + (String(r.detail || '').trim() ? ' — ' + String(r.detail).slice(0, 70) : ''))
      .join('  |  ');
  const inName = rows.filter((r) => !String(r.detail || '').trim());
  const undeclared = rows.filter((r) => !c.reasonClasses.some((k) => reasonOf(r).indexOf(k) >= 0));
  const pinned = new Set([...c.pins, ...c.corpusPins]);
  const skipped = new Set(rows.map(pinKey));
  const unpinned = rows.filter((r) => !pinned.has(pinKey(r)));
  const stale = c.pins.filter((k) => !skipped.has(k));
  const fails = [];
  if (unpinned.length) {
    fails.push(
      unpinned.length +
        ' browser skip(s) carry no pin — a skip SHRINKS this gate, so add its `group :: test` key to `browserLane.pins` in tests/expected-skips.json and justify it in the PR, or make the leg run: ' +
        named(unpinned)
    );
  }
  if (stale.length) {
    const groups = new Set(census.groups || []);
    const why = (k) => (census.groups && !groups.has(k.slice(0, k.lastIndexOf(' :: '))) ? ' [group absent]' : ' [leg ran]');
    fails.push(
      stale.length +
        ' pin(s) in `browserLane.pins` match no skip in this run — the leg now runs or was renamed, so delete the pin (this is how the realm pays back): ' +
        stale
          .slice(0, 4)
          .map((k) => k.slice(0, 110) + why(k))
          .join('  |  ')
    );
  }
  if (inName.length > c.reasonInNameOnly) {
    fails.push(
      inName.length +
        ' browser skips carry the reason in the NAME and no detail, above the declared ' +
        c.reasonInNameOnly +
        ' — hand T.skip a second argument so the reason can be declared: ' +
        named(inName)
    );
  }
  if (undeclared.length) {
    fails.push(undeclared.length + ' browser skip(s) carry a reason no `browserLane.reasonClasses` entry declares — declare the class or fix the leg: ' + named(undeclared));
  }
  return fails;
}

/* ── THE ORIGIN PREFLIGHT — a page this gate never loaded is NOT_RUN, never a verdict ────────────
   WHY. `BASE_URL` is optional and falls back to `http://127.0.0.1:8080`, and this file starts NO
   server: `npm run gates:browser:local` (`tools/browser-lane.mjs`) is what serves the tree. Row
   `2026-11-10-browser-gates-serves-nothing-on-its-default-port` measured the cost on the rig, where
   the xerj service answers 8080. Every leg then loaded a page that is not ours, the run printed
   `verdict never computed`, and it named no URL and no HTTP status — so the output read as a computed
   verdict over a page the gate never reached.

   A 200 IS NOT REACH. An unrelated service answers 200 as readily as ours, so the preflight asks for
   `__rcState`, the symbol `gateTestSuite` polls: the reach test and the first leg read one contract,
   and a port swap cannot satisfy one while failing the other.

   §🧾: a gate that examined nothing answers NOT_RUN with a reason, and this one names the URL, the
   status or the network error, and the command that serves the tree. Pure, so the selftest plants
   every arm with no server and no browser. */
export const ORIGIN_MARKER = '__rcState';
const SERVE_HINT = 'serve the tree and set BASE_URL — `npm run gates:browser:local` does both';
export function diagnoseOrigin({ url = '', status = null, body = '', error = null, marker = ORIGIN_MARKER } = {}) {
  if (error) return { ok: false, reason: `no page answered ${url}: ${error} — ${SERVE_HINT}` };
  if (status !== 200) return { ok: false, reason: `${url} answered HTTP ${status}, so this run loaded no page of ours — ${SERVE_HINT}` };
  const n = String(body).length;
  if (String(body).indexOf(marker) < 0) return { ok: false, reason: `${url} answered HTTP 200 with ${n} byte(s) that do not hold \`${marker}\`, so another service holds that port — ${SERVE_HINT}` };
  return { ok: true, reason: null };
}
/* The NOT_RUN object. Every leg was ELIGIBLE and every leg is EXCLUDED by the unreachable origin, so
   the population states 0 checked of 5 eligible and does not pretend the legs were never there. The
   contract refuses a `result` here (`verdict.js`: nothing was examined, so nothing was measured), so
   the URL and the status live in the `reason`, which is the only field a reader gets. */
export function originNotRunVerdict(reason, at) {
  return makeVerdict({
    gate: 'browser-gates',
    status: 'NOT_RUN',
    population: { checked: 0, eligible: LEGS.length, excluded: LEGS.length },
    criterion: CRIT,
    result: null,
    evidence: ['tests/browser-gates.mjs', 'tools/browser-lane.mjs'],
    reason,
    tool: 'tests/browser-gates.mjs',
    ...(at ? { commit: null, commitReason: 'selftest', at } : {})
  });
}

function selftest() {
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
  const L = (name, fails = [], threw = null) => ({ name, fails, threw });
  const all = LEGS.map((name) => L(name));
  const green = browserGatesVerdict(all, AT);
  eq(green.status === 'PASS' && green.population.checked === 5 && green.result.filtered === false, true, '§3d · five clean legs ⇒ PASS over 5/5');
  const red = browserGatesVerdict([L(LEGS[0], ['Dex-Test-Suite RED — 2 failing']), L(LEGS[1]), L(LEGS[2]), L(LEGS[3]), L(LEGS[4])], AT);
  eq(red.status === 'FAIL' && /Dex-Test-Suite/.test(red.reason), true, '§3d plant · a red leg ⇒ FAIL, named');
  const mob = browserGatesVerdict([L(LEGS[0]), L(LEGS[1]), L(LEGS[2]), L(LEGS[3]), L(LEGS[4], ['mobile-viewport: index.html needs 732 px at a 375 px device'])], AT);
  eq(mob.status === 'FAIL' && /375 px device/.test(mob.reason), true, '§3d plant · a red mobile-viewport leg ⇒ FAIL, the page and the width named');
  const crashed = browserGatesVerdict([L(LEGS[0], [], 'Error: page crashed'), L(LEGS[1]), L(LEGS[2]), L(LEGS[3]), L(LEGS[4])], AT);
  eq(crashed.status === 'UNKNOWN' && /page crashed/.test(crashed.reason), true, '§3d plant · a leg that THREW ⇒ UNKNOWN (it decided nothing), never green');
  const nn = browserGatesVerdict([L(LEGS[2])], { ...AT, selectedBy: 'NN_ONLY=1' });
  eq(
    nn.status === 'PASS' && nn.result.filtered === true && nn.result.excludedBy === 'NN_ONLY=1' && JSON.stringify(nn.population) === JSON.stringify({ checked: 1, eligible: 5, excluded: 4 }),
    true,
    '§3d plant · NN_ONLY ⇒ a declared exclusion: PASS over 1/5, filtered'
  );
  eq(/NOT the gate/.test(nn.result.consumerRule || ''), true, '§3d plant · …with the consumer rule');
  const mobOnly = browserGatesVerdict([L(LEGS[4])], { ...AT, selectedBy: 'MOBILE_ONLY=1' });
  eq(
    mobOnly.status === 'PASS' && mobOnly.result.excludedBy === 'MOBILE_ONLY=1' && JSON.stringify(mobOnly.population) === JSON.stringify({ checked: 1, eligible: 5, excluded: 4 }),
    true,
    '§3d plant · MOBILE_ONLY ⇒ a declared exclusion: PASS over 1/5, filtered'
  );
  const missing = browserGatesVerdict([L(LEGS[0]), L(LEGS[1]), L(LEGS[2]), L(LEGS[4])], AT);
  eq(
    missing.status === 'UNKNOWN' && /night-seal/.test(missing.reason) && missing.population.excluded === 1,
    true,
    '§3d plant · a leg missing with NO selector ⇒ an unplanned NOT_RUN: UNKNOWN, the leg named, counted excluded'
  );
  eq(browserGatesVerdict([], AT).status, 'NOT_RUN', '§3d plant · nothing ran ⇒ NOT_RUN');
  eq(verdictSample().status === 'PASS' && verdictSample().producedBy.commit === null, true, '§3d · --verdict-sample: five scratch legs ⇒ PASS, no commit');
  /* ── the browser skip pins · rows 2026-11-08-the-browser-lane-has-no-skip-budget, 2026-11-30-the-browser-skip-ceiling-sits-at-its-own-census ── */
  const row = (test, detail) => ({ group: 'G', test, detail });
  const cen = (rows, groups = ['G']) => ({ floorGroups: 900, rcGroups: 12, groups, rows });
  const PINNED = [row('a', 'Node-lane only — fs'), row('b', 'browser lane cannot import tools/x.mjs'), row('Y not in env — Node-lane only', '')];
  const CFG = { pins: PINNED.map(pinKey), corpusPins: ['G :: c'], reasonClasses: ['Node-lane only', 'browser lane cannot', 'committed input absent'], reasonInNameOnly: 1 };
  const CORPUS = row('c', 'committed input absent — uploads/ is gitignored');
  eq(auditBrowserSkips(cen([...PINNED, CORPUS]), CFG).length, 0, 'skip pins · every skip pinned, every pin skipped, one reason-in-name ⇒ clean');
  eq(auditBrowserSkips(cen(PINNED), CFG).length, 0, 'skip pins · a corpus pin that RAN is tolerated — a corpus-bearing checkout runs that leg');
  const extra = auditBrowserSkips(cen([...PINNED, row('d', 'Node-lane only — fs')]), CFG);
  eq(
    extra.length === 1 && /1 browser skip\(s\) carry no pin/.test(extra[0]) && extra[0].indexOf('G :: d — Node-lane only — fs') >= 0,
    true,
    'skip pins plant · ONE unpinned skip ⇒ FAIL, the leg named by its pin key, the reason after it'
  );
  eq(
    auditBrowserSkips(cen([...PINNED, row('d', 'Node-lane only — fs')]), { ...CFG, pins: [...CFG.pins, extra[0].split('or make the leg run: ')[1].split(' — ')[0]] }).length,
    0,
    'skip pins · the key the failure PRINTS, pasted into the pins, clears it (board #10911)'
  );
  const swap = auditBrowserSkips(cen([PINNED[0], PINNED[2], row('d', 'Node-lane only — fs')]), CFG);
  eq(
    swap.length === 2 && /carry no pin/.test(swap[0]) && /1 pin\(s\) .* match no skip/.test(swap[1]) && /G :: b \[leg ran\]/.test(swap[1]),
    true,
    'skip pins plant · a SWAP at the same count ⇒ FAIL twice: the new leg unpinned, the old pin stale (the case a count cannot see)'
  );
  const gone = auditBrowserSkips(cen([PINNED[0], PINNED[2]], ['H']), CFG);
  eq(gone.length === 1 && /\[group absent\]/.test(gone[0]), true, 'skip pins plant · a pin whose group left the floor ⇒ FAIL, named as group absent');
  const novel = auditBrowserSkips(cen([...PINNED, row('e', 'a reason nobody declared')]), { ...CFG, pins: [...CFG.pins, 'G :: e'] });
  eq(novel.length === 1 && /no `browserLane.reasonClasses` entry declares/.test(novel[0]), true, 'skip pins plant · a PINNED skip with a NOVEL reason ⇒ FAIL');
  const inname = auditBrowserSkips(cen([...PINNED, row('q — browser lane cannot x', '')]), { ...CFG, pins: [...CFG.pins, 'G :: q — browser lane cannot x'] });
  eq(inname.length === 1 && /carry the reason in the NAME/.test(inname[0]), true, 'skip pins plant · a SECOND reason-in-name skip ⇒ FAIL, the legs named');
  eq(auditBrowserSkips(null, CFG).length, 1, 'skip pins · an unreadable census FAILS — it examined nothing');
  eq(/no readable `browserLane` pin block/.test(auditBrowserSkips(cen([]), null)[0]), true, 'skip pins · a lost block FAILS CLOSED, as run-tests.mjs does with the allow-list');
  eq(
    /no readable `browserLane` pin block/.test(auditBrowserSkips(cen([]), { budget: 3, reasonClasses: ['x'], reasonInNameOnly: 1 })[0]),
    true,
    'skip pins · the retired `budget` shape is not a pin block'
  );
  eq(
    BROWSER_LANE !== null && Array.isArray(BROWSER_LANE.pins) && BROWSER_LANE.pins.length > 0 && BROWSER_LANE.reasonClasses.length > 0,
    true,
    'skip pins · the SHIPPED block in tests/expected-skips.json is readable and non-empty'
  );
  eq(
    BROWSER_LANE !== null && new Set([...BROWSER_LANE.pins, ...BROWSER_LANE.corpusPins]).size === BROWSER_LANE.pins.length + BROWSER_LANE.corpusPins.length,
    true,
    'skip pins · the SHIPPED pins hold no duplicate key and no key in both lists'
  );
  /* ── the origin preflight · every arm planted with no server and no browser ──────────────────── */
  const pfUrl = 'http://127.0.0.1:8080/Dex-Test-Suite.html';
  eq(diagnoseOrigin({ url: pfUrl, status: 200, body: '<script>window.__rcState = "pending";</script>' }).ok, true, 'preflight · a 200 holding the polled symbol is reach');
  const pfOther = diagnoseOrigin({ url: pfUrl, status: 200, body: '{"service":"xerj","ok":true}' });
  eq(pfOther.ok === false && /another service holds that port/.test(pfOther.reason), true, 'preflight plant · a 200 from an unrelated service is NOT reach, and the reason says which port');
  eq(/28 byte\(s\)/.test(pfOther.reason), true, 'preflight plant · the reason states the size of what answered, so a stub is distinguishable from a page');
  const pfMissing = diagnoseOrigin({ url: pfUrl, status: 404 });
  eq(pfMissing.ok === false && /answered HTTP 404/.test(pfMissing.reason), true, 'preflight plant · a 404 names the status the gate got');
  const pfDead = diagnoseOrigin({ url: pfUrl, error: 'fetch failed: ECONNREFUSED' });
  eq(pfDead.ok === false && /ECONNREFUSED/.test(pfDead.reason) && pfDead.reason.includes(pfUrl), true, 'preflight plant · a refused connection names the error AND the URL');
  eq(
    [pfOther, pfMissing, pfDead].every((d) => /gates:browser:local/.test(d.reason)),
    true,
    'preflight · every refusal names the one command that serves the tree'
  );
  /* ANTI-VACUITY. A marker absent from the served page would make the preflight refuse every run,
     and a marker nothing polls would make it pass a page the first leg cannot use. Both are read
     from the tree, not asserted: the page must hold the symbol, and this file must poll it. */
  const pfSuite = readFileSync(new URL('../Dex-Test-Suite.html', import.meta.url), 'utf8');
  eq(pfSuite.includes(ORIGIN_MARKER), true, `preflight anti-vacuity · Dex-Test-Suite.html holds ${ORIGIN_MARKER}, so reach is satisfiable`);
  const pfSelf = readFileSync(new URL('./browser-gates.mjs', import.meta.url), 'utf8');
  eq(pfSelf.includes('window.' + ORIGIN_MARKER + " === 'done'"), true, 'preflight anti-vacuity · the marker is the symbol the first leg polls, not a second contract');
  const pfNr = originNotRunVerdict('nothing answered', AT.at);
  eq(pfNr.status === 'NOT_RUN' && pfNr.population.checked === 0 && pfNr.population.excluded === pfNr.population.eligible, true, '§🧾 · an unreached origin is NOT_RUN over 0 of 5 checked');
  eq(pfNr.reason === 'nothing answered' && pfNr.result === null, true, '§🧾 · the NOT_RUN object carries the reason, and no result, because nothing was examined');
  console.log(`all ${n} selftests passed`);
}

const ARGV = process.argv.slice(2);
if (ARGV.includes('--selftest')) {
  selftest();
  process.exit(0);
}
if (ARGV.includes('--verdict-sample')) {
  console.log(JSON.stringify(verdictSample()));
  process.exit(0);
}
const JSON_OUT = ARGV.includes('--json');
/* ── `--label <text>` (REPEATABLE): PROVE A NAMED ASSERTION ACTUALLY RAN ──────────────────────────
   A green summary does not distinguish "passed" from "never executed", and this lane's own history is
   the reason: a source-scan gate whose file is wired into only ONE lane reads nothing in the other and
   still reports green (#816, 5316 passed / 1 failing against 5494/5494 in node). Sessions have been
   hand-rolling this check by re-opening the page in a scratch script — twice on 2026-09-27 alone, once
   with a stale absolute path that produced a stack trace where a verdict should have been. Asking here
   costs one array inside an evaluate the gate already makes.
   Matched against the assertion NAME nodes by structure (`div.test .name`), the same discipline the
   failure listing below documents — never against a glyph or the whole body text, which also matches
   the app UIs the render-coverage rigs boot in iframes. */
const LABELS = ARGV.reduce((acc, a, i) => (a === '--label' && ARGV[i + 1] ? acc.concat(ARGV[i + 1]) : acc), []);
const say = (...a) => (JSON_OUT ? console.error(...a) : console.log(...a)); // --json: stdout carries ONE object

const { chromium } = await import('playwright');
const { launch } = await import('../tools/pw-launch.mjs');

const BASE = (process.env.BASE_URL || 'http://127.0.0.1:8080').replace(/\/$/, '');
/* The reach test runs BEFORE Chromium launches: an origin that holds no page of ours costs no browser
   and reports NOT_RUN, which is the state the old run printed as `verdict never computed`. */
const PREFLIGHT_URL = BASE + '/Dex-Test-Suite.html';
const origin = await (async () => {
  try {
    const res = await fetch(PREFLIGHT_URL, { signal: AbortSignal.timeout(15000) });
    return diagnoseOrigin({ url: PREFLIGHT_URL, status: res.status, body: await res.text() });
  } catch (e) {
    return diagnoseOrigin({ url: PREFLIGHT_URL, error: (e && e.message) || String(e) });
  }
})();
if (!origin.ok) {
  const v = originNotRunVerdict(origin.reason);
  if (JSON_OUT) console.log(JSON.stringify(v));
  else say(`  tepna.verdict/1: ${v.status}  ·  ${v.population.checked} checked / ${v.population.eligible} eligible / ${v.population.excluded} excluded`);
  console.error('\n⏱ BROWSER GATES NOT RUN — ' + origin.reason);
  process.exit(2);
}
const FAILS = [];
// --disable-dev-shm-usage: CI containers give /dev/shm only ~64 MB. Render-coverage boots 9 self-
// contained app bundles (each evals MBs of inlined plain-text JS) in an iframe; that overflows /dev/shm
// and the RENDERER PROCESS CRASHES mid-run — which surfaces as an EARLY waitForFunction rejection
// (~30 s in), NOT a 5-min stall. Routing Chromium shared memory to /tmp removes the crash. (Local runs
// have a large /dev/shm, which is why the suite is green there but red in CI.)
const browser = await launch(chromium);
const ctx = await browser.newContext({ viewport: { width: 1280, height: 1600 } });

/* ── Gate 1 · Dex-Test-Suite (assertions + render-coverage) ───────────────── */
async function gateTestSuite() {
  const page = await ctx.newPage();
  let crashed = false;
  page.on('pageerror', (e) => say('   [suite page error]', e.message));
  page.on('crash', () => {
    crashed = true;
    say('   [suite] RENDERER CRASHED (page "crash" event) — almost always /dev/shm OOM booting the app bundles');
  });
  say('▸ Dex-Test-Suite.html …');
  // ?full is REQUIRED: render-coverage is ON-DEMAND (lazy, 2026-06-30). A bare open paints only the
  // headless floor and never boots the rigs → __rcState stays 'pending' and the wait below times out.
  await page.goto(BASE + '/Dex-Test-Suite.html?full', { waitUntil: 'load', timeout: 60000 });
  // Read the suite's OWN programmatic verdict (CLAUDE.md: window.__rcState + sameOriginStatus(), never
  // scrape prose). Render-coverage is complete iff __rcState === 'done'. (The old predicate waited for
  // the literal words "hang guard" in #results — brittle, and it hid the real failure mode below.)
  try {
    // CI runners are meaningfully slower than a local/dev machine for this rig (shared vCPUs, plus
    // --disable-dev-shm-usage routes iframe boot memory through disk instead of tmpfs) — the ~30-50s
    // local runtime observed a full clean pass with zero boot-skips; the codebase's own retry-once
    // boot logic + this 5-min ceiling were already CI headroom over that baseline. A run that reaches
    // 'running' with groups still legitimately accumulating (no crash, no thrown error) and just needs
    // more wall-clock is NOT the same failure mode as a genuine hang; widen the ceiling so a slow-but-
    // progressing CI runner doesn't red on wall-clock alone (BROWSER-GATES-CI-TIMEOUT 2026-07-03).
    // The options object MUST be the THIRD arg — waitForFunction(pageFunction, arg, options). Passing
    // it as the second arg (the historical bug here) makes Playwright treat it as `arg` and silently
    // fall back to the DEFAULT 30 s timeout — so the "widen the ceiling to 15 min" fix above never took
    // effect, and render-coverage (which needs ~26-30 s: the Integrator rig alone is ~14 s) raced the
    // accidental 30 s ceiling and rejected at 9 groups. `null` arg + explicit options restores the 15-min
    // ceiling. polling:500 (a timer, not the default rAF) also leaves the page idle so its `_rcYield`
    // requestIdleCallback scheduler (Dex-Test-Suite.html ~line 1075) fires between rig boots.
    await page.waitForFunction(() => window.__rcState === 'done', null, { timeout: 900000, polling: 500 });
  } catch {
    // waitForFunction rejects on EITHER a genuine 5-min stall OR an early execution-context loss
    // (renderer crash). Distinguish them and report the state actually reached, so the next run is
    // actionable instead of the old blanket "did not finish within 5 min" that masked the crash.
    let diag = null;
    try {
      diag = await page.evaluate(() => {
        const s = (window.sameOriginStatus && window.sameOriginStatus()) || {};
        return { rcState: window.__rcState || 'unknown', rcGroups: s.renderCoverageGroups || 0, bootSkips: window.__rcBootSkips || [], blocked: !!s.blocked, rcTimings: window.__rcTimings || [] };
      });
    } catch (_) {
      /* context gone → almost certainly a crash */
    }
    if (crashed || !diag) {
      FAILS.push(
        'Dex-Test-Suite: renderer CRASHED during render-coverage' +
          (diag ? ' (reached rcState=' + diag.rcState + ', ' + diag.rcGroups + ' rc groups)' : ' (execution context lost)') +
          ' — this is a CI /dev/shm OOM; chromium must launch with --disable-dev-shm-usage (see launch args above).'
      );
    } else {
      FAILS.push(
        'Dex-Test-Suite: render-coverage did not reach done within 15 min — rcState=' +
          diag.rcState +
          ', ' +
          diag.rcGroups +
          ' rc groups booted, bootSkips=' +
          JSON.stringify(diag.bootSkips) +
          (diag.blocked ? ', same-origin BLOCKED' : '') +
          '. Per-rig timings (ms) so far: ' +
          JSON.stringify(diag.rcTimings) +
          ' — a rig missing from this list is the one that was still in-flight when the ceiling hit.'
      );
    }
    try {
      await page.close();
    } catch (_) {}
    return;
  }
  const r = await page.evaluate(
    (labels) => ({
      /* The labels are tested IN the page: a run carries ~9.7 k assertion names (9731 measured 2026-09-27) and marshalling them all
       back to compare here would cost more than the gate. Booleans cross the boundary, not the corpus. */
      labelHits: labels.map((l) => Array.from(document.querySelectorAll('div.test .name')).some((d) => (d.textContent || '').indexOf(l) >= 0)),
      hasFail: !!document.querySelector('#summary .pill.fail'),
      bootSkips: window.__rcBootSkips || [],
      strayLoads: window.__rcStrayLoads || [],
      summary: (document.getElementById('summary').innerText || '').replace(/\s+/g, ' ').trim(),
      /* NAME THE FAILURES, do not just count them. This gate used to report "✕ 2 failing" and
       nothing else, so every consumer — CI log reader or a session debugging their own PR — had
       to reproduce a ~15 minute browser run just to learn WHICH assertions broke. The names are
       already in the page: the suite renders each failing assertion as `div.test.no` with `.name`
       and `.detail` children (Dex-Test-Suite.html, the `_cls=t.skip?'sk':(t.pass?'ok':'no')`
       line). Reading them costs one extra selector inside an evaluate we are already making.
       ⚠️ Selected by CLASS, not by the ✕ glyph. A glyph filter also matches the "✕ Clear" buttons
       inside the app UIs the render-coverage rigs boot in iframes — measured while debugging
       #2352, where it returned button labels instead of assertions. Match structure, not
       presentation. Capped at 25 so a mass failure cannot flood a CI log. */
      failures: Array.from(document.querySelectorAll('div.test.no'))
        .slice(0, 25)
        .map((d) => {
          const n = ((d.querySelector('.name') || {}).textContent || '').trim();
          const det = ((d.querySelector('.detail') || {}).textContent || '').trim();
          return det ? n + '  —  ' + det : n;
        })
        .filter((t) => t.length > 0),
      failTotal: document.querySelectorAll('div.test.no').length,
      /* THE SKIP CENSUS, sliced at the suite's OWN marker: `window.__headlessCount` is where the
         shared groups end and render-coverage begins (Dex-Test-Suite.html sets it once the floor
         finishes). Render-coverage's own skips are environmental — a cold-boot iframe, a budget
         stall — and already reported as `bootSkips`, so they are counted and EXCLUDED here rather
         than pinned, which would red a slow runner on wall-clock. 197 rows cross the boundary,
         not the ~9.7 k assertion names the labels check deliberately keeps in the page. */
      skips: (() => {
        if (typeof ALL_GROUPS === 'undefined' || !ALL_GROUPS) return null;
        const floor = typeof window.__headlessCount === 'number' ? window.__headlessCount : ALL_GROUPS.length;
        const rows = [];
        ALL_GROUPS.slice(0, floor).forEach((G) => {
          (G.tests || []).forEach((t) => {
            if (t.skip) rows.push({ group: G.title, test: t.name, detail: t.detail == null ? '' : String(t.detail) });
          });
        });
        return { floorGroups: floor, rcGroups: ALL_GROUPS.length - floor, groups: ALL_GROUPS.slice(0, floor).map((G) => G.title), rows };
      })(),
      /* The rows above are only as complete as the page's markup. Before the suite escaped its
         names, an unclosed `<script …>` inside one detail turned every later row into script text:
         4633 of 13198 rows rendered, and a failing row past the break had no element to name
         (RESIDUE 2026-10-19-the-browser-gate-counts-a-failure-it-cannot-name). `ALL_GROUPS` is the
         suite's top-level `let`, the same in-memory list its pill counts from. */
      rowsRendered: document.querySelectorAll('#results div.test').length,
      rowsInMemory: typeof ALL_GROUPS === 'undefined' ? null : ALL_GROUPS.reduce((a, G) => a + G.tests.length, 0)
    }),
    LABELS
  );
  if (r.rowsInMemory !== null && r.rowsRendered !== r.rowsInMemory) {
    FAILS.push('Dex-Test-Suite rendered ' + r.rowsRendered + ' of ' + r.rowsInMemory + ' test rows — a title, name or detail broke the page markup, so a failure past the break cannot be named here');
  }
  say('   summary:', r.summary + (r.bootSkips.length ? '   [boot-skips: ' + r.bootSkips.join(', ') + ']' : ''));
  if (r.strayLoads.length) say('   stray loads refused by bootRig:', r.strayLoads.join(', '));
  if (r.skips) {
    const P = BROWSER_LANE && Array.isArray(BROWSER_LANE.pins) && Array.isArray(BROWSER_LANE.corpusPins) ? BROWSER_LANE : null;
    const ran = P ? P.corpusPins.filter((k) => !r.skips.rows.some((x) => pinKey(x) === k)).length : 0;
    say(
      '   browser skips:',
      r.skips.rows.length +
        ' against ' +
        (P ? P.pins.length + ' pins + ' + P.corpusPins.length + ' corpus pins' : '(no pins declared)') +
        ' over ' +
        r.skips.floorGroups +
        ' headless-floor groups (' +
        r.skips.rcGroups +
        ' render-coverage groups excluded)' +
        (ran > 0 ? ' — ' + ran + ' corpus pin(s) ran: this checkout carries the corpus' : '')
    );
  }
  auditBrowserSkips(r.skips, BROWSER_LANE).forEach((f) => FAILS.push('Dex-Test-Suite skip pins — ' + f));
  say('   rows rendered:', r.rowsRendered + ' of ' + (r.rowsInMemory === null ? '(ALL_GROUPS unreadable)' : r.rowsInMemory));
  r.failures.forEach((f) => say('   ✕', f));
  if (r.failTotal > r.failures.length) say('   … and ' + (r.failTotal - r.failures.length) + ' more (listing capped at 25)');
  if (r.hasFail) FAILS.push('Dex-Test-Suite RED — ' + r.summary + (r.failures.length ? '\n     ' + r.failures.join('\n     ') : ''));
  /* AN ABSENT LABEL IS A FAILURE, not a note: the caller asked whether a named assertion ran, and "it did
     not" is the answer that matters — a lane that stayed green while the assertion never executed is the
     exact state this flag exists to refuse. Present labels are reported too, so the check is visible when
     it passes rather than only when it bites. */
  LABELS.forEach((l, i) => {
    if (r.labelHits[i]) say('   ✓ label ran: ' + l);
    else FAILS.push('--label "' + l + '" matched NO assertion name in the run — it did not execute in this lane (a green summary does not say it did)');
  });
  await page.close();
}

/* ── Gate 2 · verify-provenance (build manifest + fixture audit) ──────────── */
async function gateProvenance() {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => say('   [provenance page error]', e.message));
  say('▸ verify-provenance.html …');
  await page.goto(BASE + '/verify-provenance.html', { waitUntil: 'load', timeout: 60000 });
  /* ── WAIT ON THE DECLARED COUNT, NOT A LITERAL (2026-09-27) ─────────────────────────────────────
     This waited for `rows >= 8` and its message said "all 8 bundles", while GATE A's population is NINE
     (`manifest-gate.js MANIFEST_BUNDLES`: 8 apps + Integrator.html). Two records of one number, and they
     had already drifted apart.

     🔴 THIS IS HYGIENE, NOT A DEFECT THAT LET SOMETHING THROUGH, and the distinction is recorded because
     I first believed the opposite. The rows come from `MANIFEST_BUNDLES` itself, never from the assembled
     ledger, so the count is 9 whatever the provenance fragments do — the floor was not a path to a false
     pass. I had reasoned that a dropped fragment would leave 8 rows and satisfy `>= 8`; measured in
     Chrome against the UNCHANGED page with one fragment moved away, the flags read
     `{gateA_ok:false, provOK:false, badPills:1, rows:9}`, because `gateACompare` scores an absent
     committed hash as `missing-committed` and `ok` requires `missing === 0`. The page already refuses.
     What is fixed here is only that the wait and the message no longer carry a stale literal. */
  const DECLARED_BUNDLES = ManifestGate.MANIFEST_BUNDLES.length;
  if (DECLARED_BUNDLES < 9) FAILS.push('verify-provenance: MANIFEST_BUNDLES reports only ' + DECLARED_BUNDLES + ' bundles — refusing to wait on a population that small rather than trusting it');
  try {
    await page.waitForFunction((n) => document.querySelectorAll('#manifest tbody tr').length >= n, DECLARED_BUNDLES, { timeout: 180000 });
  } catch {
    const got = await page.evaluate(() => document.querySelectorAll('#manifest tbody tr').length).catch(() => 'unknown');
    FAILS.push('verify-provenance: build manifest populated ' + got + ' of ' + DECLARED_BUNDLES + ' declared bundles');
    await page.close();
    return;
  }
  await page.waitForTimeout(2500);
  const out = await page.evaluate(() => {
    const reds = [...document.querySelectorAll('#manifest .pill.bad, #manifest td.bad, #fixtures .pill.bad, #fixtures td.bad')];
    return {
      bundles: document.querySelectorAll('#manifest tbody tr').length,
      fixtures: document.querySelectorAll('#fixtures tbody tr').length,
      reds: reds.map((e) => (e.closest('tr')?.innerText || '').replace(/\s+/g, ' ').trim()).slice(0, 30)
    };
  });
  say(`   ${out.bundles} bundles · ${out.fixtures} fixtures audited`);
  if (out.reds.length) FAILS.push('verify-provenance RED verdicts:\n   - ' + out.reds.join('\n   - '));
  await page.close();
}

/* ── Gate 3 · no-network invariant (privacy: 0 remote egress across the shipped surfaces) ── */
async function gateNoNetwork() {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => say('   [no-network page error]', e.message));
  say('▸ no-network.html …');
  await page.goto(BASE + '/no-network.html', { waitUntil: 'load', timeout: 60000 });
  // Read the gate's OWN verdict (window.__noNetworkOK + noNetworkStatus()), never scrape prose.
  // It boots the 8 bundles + 2 orchestrators in trapped iframes; an unsettled boot is a SKIP inside
  // the gate (static layer is authoritative), so the verdict still resolves without a CI /dev/shm red.
  try {
    await page.waitForFunction(() => typeof window.__noNetworkOK === 'boolean', null, { timeout: 180000 });
  } catch {
    FAILS.push('no-network: verdict never computed (gate did not finish scanning/booting the surfaces)');
    await page.close();
    return;
  }
  const s = await page.evaluate(() => (window.noNetworkStatus ? window.noNetworkStatus() : { ok: window.__noNetworkOK }));
  say(
    '   static:' +
      s.static +
      ' runtime:' +
      s.runtime +
      ' python:' +
      s.python +
      ' canary:' +
      s.canary +
      ' · ' +
      s.surfacesScanned +
      ' surfaces, ' +
      s.looseModules +
      ' modules (' +
      s.workerTargets +
      ' worker target(s), ' +
      s.workerUnreadable +
      ' unreadable, ' +
      s.strippedTransport +
      ' served-only transport, ' +
      s.modulesExcluded +
      ' excluded), ' +
      s.surfacesBooted +
      ' booted'
  );
  if (!s.ok)
    FAILS.push(
      'no-network RED — static:' +
        s.static +
        ' runtime:' +
        s.runtime +
        ' python:' +
        s.python +
        ' canary:' +
        s.canary +
        ' (staticHits=' +
        s.staticRemoteHits +
        ', runtimeHits=' +
        s.runtimeRemoteHits +
        ', pyHits=' +
        s.pythonEgressHits +
        ')' +
        /* Name the hits. A count alone sends the reader back to the browser to find them. */
        (s.staticRemoteList && s.staticRemoteList.length ? '\n     static: ' + s.staticRemoteList.join('\n     static: ') : '') +
        (s.workerUnreadableList && s.workerUnreadableList.length ? '\n     unreadable worker target: ' + s.workerUnreadableList.join('\n     unreadable worker target: ') : '') +
        (s.stripProofFailList && s.stripProofFailList.length ? '\n     unproved strip: ' + s.stripProofFailList.map((f) => f.page + ' — ' + f.why).join('\n     unproved strip: ') : '')
    );
  await page.close();
}

/* ── CAPTURE-NIGHT-SEAL phase C — the in-page reader, on the committed vector and the EIGHT plants ──
   WebCrypto and DecompressionStream are browser-only in the sense that matters: a Node co-load runs
   the same reader (the node lane does, on the same vector) but cannot see OverDex's WIRING of it —
   the file input, the IndexedDB card store, the badge, the verdict object on `OverDex.seals`. This
   leg drives the real `ingest()` path in the served OverDex.html with File objects built from the
   committed bytes, and reads the page's own verdicts, never its prose.

   The eight plants (brief §6 + the consent-mirror plant of #2801, capture-host/tests/vectors/tepna-seal-1/plants/expected.json + the
   three a reader builds itself): each must red BY NAME in-page, and the denominator is an equality
   — eight enumerated, eight seen. `consent absent` is the one that must NOT refuse (reads null). */
async function gateNightSeal() {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => say('   [overdex page error]', e.message));
  say('▸ OverDex.html · sealed night (tepna-seal/1) …');
  await page.goto(BASE + '/OverDex.html', { waitUntil: 'load', timeout: 60000 });
  const { readFileSync } = await import('node:fs');
  const { join, dirname } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const here = dirname(fileURLToPath(import.meta.url));
  const vdir = join(here, '..', 'capture-host', 'tests', 'vectors', 'tepna-seal-1');
  const exp = JSON.parse(readFileSync(join(vdir, 'expected.json'), 'utf8'));
  const plantsExp = JSON.parse(readFileSync(join(vdir, 'plants', 'expected.json'), 'utf8'));
  const b64 = (p) => readFileSync(p).toString('base64');
  const vector = b64(join(vdir, exp.seal));
  const plants = {};
  for (const [name, rec] of Object.entries(plantsExp)) plants[name] = { b64: b64(join(vdir, 'plants', rec.file)), expect: rec.expect };
  const r = await page.evaluate(
    async ({ exp, vector, plants }) => {
      const O = window.OverDex;
      if (!O || !O.seals) return { error: 'OverDex.seals surface absent — night-seal not wired' };
      if (!window.NightSeal) return { error: 'NightSeal not loaded' };
      const toU8 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
      const fileOf = (s, name) => new File([toU8(s)], name);
      /* The manifest lands in a LATER promise link than the seal verdict. `openSeal`'s `.then` pushes
         the outcome, and only then does `ingestFiles` await `readText` over the extracted streams
         before it assigns ITEMS and renders. `ingest` disables #runBtn synchronously and re-enables it
         in that same `.then`, so the button is the page's own "I finished reading" signal, and it says
         nothing about the rel paths this gate asserts. */
      const manifestReady = async () => {
        for (let i = 0; i < 200; i++) {
          const b = document.getElementById('runBtn');
          if (b && !b.disabled) return true;
          await new Promise((res) => setTimeout(res, 50));
        }
        return false;
      };
      /* An ingest is async and un-awaited by design, and its SEAL verdict lands before its manifest.
         Returning on the verdict alone let the next ingest start while this one was still reading, so
         the renders interleaved and a later read saw an EARLIER file's manifest (measured 2026-11-19
         under a planted 900 ms readAsText: the loose-file badge read back as the vector's). Wait for
         the whole ingest, so the gate's sequential reads below hold. */
      const ingestOne = async (file, card) => {
        await O.seals.setCard(exp.boxId, exp.keyId, card);
        await O.seals.ingestFiles([file]);
        for (let i = 0; i < 200; i++) {
          const L = O.seals.list();
          if (L.length && L[L.length - 1].verdict) {
            await manifestReady();
            return L[L.length - 1];
          }
          await new Promise((res) => setTimeout(res, 50));
        }
        return { status: 'TIMEOUT' };
      };
      const good = { cardKeyHex: exp.cardKeyHex, fingerprint: exp.boxKeyFingerprint, knownRevision: null };
      const out = { vector: null, plants: {}, badges: {}, manifestSettled: null };
      // the vector opens, verified, three streams, badge reads sealed·verified, verdict PASS and VALID
      const v = await ingestOne(fileOf(vector, exp.seal), good);
      const rb = document.getElementById('runBtn');
      out.manifestSettled = rb ? !rb.disabled : null;
      out.vector = {
        status: v.status,
        kind: v.kind || null,
        streams: v.streams,
        badge: v.badge && v.badge.text,
        verdictValid: v.verdict && v.verdict.valid,
        verdictStatus: v.verdict && v.verdict.status,
        items: (O.items() || []).map((it) => ({ rel: it.relPath, klass: it.klass }))
      };
      // the four sealer-built plants
      for (const [name, pl] of Object.entries(plants)) {
        const o = await ingestOne(fileOf(pl.b64, 'plant.tepna'), good);
        out.plants[name] = {
          status: o.status,
          kind: o.kind || null,
          consent: o.consent,
          badge: o.badge && o.badge.text,
          expect: pl.expect,
          verdictValid: o.verdict && o.verdict.valid,
          tampered: o.streams && o.streams.tampered,
          opened: o.streams && o.streams.opened
        };
      }
      // the three a reader builds from the base vector (the sealer-built four are above)
      const wrong = await ingestOne(fileOf(vector, exp.seal), { cardKeyHex: '101112131415161718191a1b1c1d1e1f', fingerprint: exp.boxKeyFingerprint, knownRevision: null });
      out.plants['wrong card key'] = { status: wrong.status, kind: wrong.kind || null, expect: 'card-key', verdictValid: wrong.verdict && wrong.verdict.valid };
      const stale = await ingestOne(fileOf(vector, exp.seal), { cardKeyHex: exp.cardKeyHex, fingerprint: exp.boxKeyFingerprint, knownRevision: 2 });
      out.plants['stale revision'] = { status: stale.status, kind: stale.kind || null, expect: 'revision', verdictValid: stale.verdict && stale.verdict.valid };
      // a forged header: change one clear-header field, keep the box's signature and payload
      const blob = toU8(vector);
      const n = 10,
        dv = new DataView(blob.buffer);
      const hlen = dv.getUint32(n);
      const hdr = JSON.parse(new TextDecoder().decode(blob.subarray(n + 4, n + 4 + hlen)));
      hdr.night = '2026-09-21';
      const nh = new TextEncoder().encode(JSON.stringify(hdr, Object.keys(hdr).sort()));
      const forged = new Uint8Array(n + 4 + nh.length + (blob.length - (n + 4 + hlen)));
      forged.set(blob.subarray(0, n), 0);
      new DataView(forged.buffer).setUint32(n, nh.length);
      forged.set(nh, n + 4);
      forged.set(blob.subarray(n + 4 + hlen), n + 4 + nh.length);
      const fg = await ingestOne(new File([forged], exp.seal), good);
      out.plants['forged header'] = { status: fg.status, kind: fg.kind || null, expect: 'signature', verdictValid: fg.verdict && fg.verdict.valid };
      // legacy: a loose file that came from no seal carries the honest default badge
      await O.seals.ingestFiles([new File(['Time,Oxygen Level,Pulse Rate,Motion\n2026-09-20T22:00:00,97,60,0\n'], 'loose.csv')]);
      out.badges.legacySettled = await manifestReady();
      out.badges.legacy = (document.querySelector('#manifest .seal') || {}).textContent || null;
      /* OW-1 (Tern batch 92 F1, F2) · the APP side of a walk refusal. `fromDataTransfer` resolves
         { files, refused }, and this seam takes both. A path the browser would not open reaches the
         manifest as an `error` row that names the reason, and it carries no File at all. The node
         lane pins the walk's two sync pieces; only this leg sees the wiring. */
      await O.seals.ingestFiles([], [{ path: 'trip/locked/', reason: 'NotReadableError: the folder refused' }]);
      out.walkRefusal = {
        settled: await manifestReady(),
        items: (O.items() || []).map((it) => ({ rel: it.relPath, klass: it.klass, note: it.note || null, file: !!it.file }))
      };
      return out;
    },
    { exp, vector, plants }
  );
  if (r.error) {
    FAILS.push('night-seal: ' + r.error);
    await page.close();
    return;
  }
  const v = r.vector;
  say('   vector:', v.status, v.badge, '· streams', JSON.stringify(v.streams), '· verdict', v.verdictStatus, v.verdictValid ? 'valid' : 'INVALID');
  if (v.status !== 'PASS') FAILS.push('night-seal: the committed vector did not open as PASS — ' + v.status + ' ' + (v.kind || ''));
  if (!(v.streams && v.streams.opened === 3 && v.streams.verified === 3 && v.streams.tampered.length === 0))
    FAILS.push('night-seal: vector streams ' + JSON.stringify(v.streams) + ', want 3 opened / 3 verified / 0 tampered');
  if (!/^sealed · box TESTBOX0 · closed \d\d:\d\d · verified$/.test(v.badge || '')) FAILS.push('night-seal: vector badge reads ' + JSON.stringify(v.badge));
  if (!v.verdictValid) FAILS.push("night-seal: the vector's tepna.verdict/1 does not validate under verdict.js");
  if (r.manifestSettled !== true) FAILS.push('night-seal: the page did not finish reading the unsealed streams within 10 s, so the manifest below was never populated');
  if (!v.items.some((it) => /^TESTBOX0-2026-09-20\//.test(it.rel))) FAILS.push('night-seal: the unsealed streams did not enter the manifest under <boxId>-<night>/');
  // the EIGHT plants — an equality on the count, each by name
  const names = Object.keys(r.plants);
  say('   plants seen:', names.length, '—', names.join(' · '));
  if (names.length !== 12) FAILS.push('night-seal: ' + names.length + ' plants seen, the denominator is TWELVE');
  for (const [name, o] of Object.entries(r.plants)) {
    const tag = '   plant ' + name + ': ' + o.status + ' ' + (o.kind || '') + (o.badge ? ' — ' + o.badge : '');
    say(tag);
    if (o.expect === null) {
      if (o.status !== 'PASS' || o.consent !== null) FAILS.push('night-seal plant "' + name + '": must OPEN with consent null, got ' + o.status + ' consent=' + JSON.stringify(o.consent));
    } else if (name === 'flipped byte in one stream') {
      // a LISTED stream whose bytes moved: the night opens and that stream reds BY NAME (status FAIL, streams opened)
      if (!(o.status === 'FAIL' && o.kind === o.expect && o.opened === 3 && o.tampered && o.tampered.length === 1))
        FAILS.push('night-seal plant "' + name + '": want FAIL ' + o.expect + ' with the other streams open, got ' + JSON.stringify(o));
      if (!/^TAMPERED: synthetic_oxydex_o2ring\.csv$/.test(o.badge || '')) FAILS.push('night-seal plant "' + name + '": badge must name the stream, got ' + JSON.stringify(o.badge));
    } else if (name === 'unlisted stream with a flipped byte') {
      // a stream with NO manifest line: nothing hashes it, so the bag refuses BEFORE any stream opens,
      // and the badge gives the reason rather than a tamper claim the reader never measured (Tern #11826 F1)
      if (!(o.status === 'FAIL' && o.kind === o.expect && o.opened === 0)) FAILS.push('night-seal plant "' + name + '": want FAIL ' + o.expect + ' before any stream opens, got ' + JSON.stringify(o));
      if (!/^REFUSED: synthetic_ecgdex_h10\.txt — present in data\/ and not listed in manifest-sha256\.txt$/.test(o.badge || ''))
        FAILS.push('night-seal plant "' + name + '": the badge must name the omission, got ' + JSON.stringify(o.badge));
    } else if (!(o.status === 'FAIL' && o.kind === o.expect)) FAILS.push('night-seal plant "' + name + '": want FAIL ' + o.expect + ', got ' + o.status + ' ' + (o.kind || ''));
    if (o.verdictValid === false) FAILS.push('night-seal plant "' + name + '": its tepna.verdict/1 does not validate');
  }
  if (r.plants['unknown signing key'] && !/unknown key/.test(r.plants['unknown signing key'].badge || ''))
    FAILS.push('night-seal: the unknown-key badge must say so, got ' + JSON.stringify(r.plants['unknown signing key'].badge));
  if (r.badges.legacySettled !== true) FAILS.push('night-seal: the page did not finish reading the loose file within 10 s, so the badge below was never rendered');
  if (r.badges.legacy !== 'unsealed folder — provenance unknown') FAILS.push('night-seal: a loose file must carry "unsealed folder — provenance unknown", got ' + JSON.stringify(r.badges.legacy));
  const wr = r.walkRefusal || {};
  const wrRow = (wr.items || []).find((it) => it.rel === 'trip/locked/');
  if (wr.settled !== true) FAILS.push('OW-1: the page never settled the manifest over a refused walk path, so the row below was never rendered');
  else if (!wrRow) FAILS.push('OW-1: a refused walk path reached no manifest row, got ' + JSON.stringify(wr.items || []));
  else if (wrRow.klass !== 'error') FAILS.push('OW-1: a refused walk path must list under error, got ' + wrRow.klass);
  else if (!/NotReadableError/.test(wrRow.note || '')) FAILS.push('OW-1: the refused-path row names no reason, got ' + JSON.stringify(wrRow.note));
  else if (wrRow.file) FAILS.push('OW-1: the refused-path row carries a File the browser never opened');
  else say('   walk refusal: 1 error row ·', wrRow.note);
  await page.close();
}

/* ── Gate 5 · mobile-viewport — THE PHONE-WIDTH FLOOR ────────────────────────────────────────────
   Every other leg runs in the one 1280 x 1600 context above. Row
   `2026-11-08-no-gate-renders-a-phone-viewport` measured what that costs: no gate rendered any
   surface at a phone width, and the July audit's own overflow check was blind.
   `scrollWidth - innerWidth` reads 0 on a page that overflows. A page carrying
   `<meta name="viewport" content="width=device-width">` GROWS its layout viewport to fit wide
   content, so `innerWidth` becomes the content width and the difference cancels. All three
   page-width defects that row cites read clean under it.

   Measured 2026-11-09 over the twelve pages below, each at 375 px:
     · `isMobile: true`  — index.html reads innerWidth 732, CPAPDex.html 522, the other ten read 375.
     · `isMobile: false` — every page reads 375 and the growth is invisible.
   Chromium honours the meta viewport only under mobile emulation, so that flag IS the leg.

   THE INVARIANT: `innerWidth` equals the device width, so the layout viewport did not grow.

   THE BASELINE IS A SET OF NAMES, NEVER A SET OF WIDTHS, and it may only SHRINK. A page outside it
   that grows reds. A page inside it that stops growing reds too, so a fix must delete its entry.
   The baseline is now EMPTY, because every owned page holds at the device width. An empty baseline
   carries no anti-vacuity proof, so the leg plants its own control below: a 900 px box on a page
   the leg itself writes. Emulation that stopped applying reads 375 for that box and reds, rather
   than passing silently over twelve pages it never really constrained.
   A width is logged and never asserted. The rig and the CI runner fall back to different system
   faces, because the repo ships no webfont, so a page's content width need not match across the
   two. One thing this leg therefore cannot see is a baselined page getting WORSE. */
const MOBILE_W = 375;
/* The nine GATE A bundles come from manifest-gate.js. tools/build.mjs declares the two
   orchestrators as `ORCHESTRATORS` and exports nothing, so their names sit here. `index.html` is
   the landing page, which holds at the device width since the nav wrapped below 880 px. */
const MOBILE_ORCHESTRATORS = ['Data Unifier.html', 'OverDex.html'];
const MOBILE_PAGES = [...ManifestGate.MANIFEST_BUNDLES, ...MOBILE_ORCHESTRATORS, 'index.html'];
const MOBILE_OVERFLOW_BASELINE = [];
/* THE POPULATED STATE. Every assertion above reads an EMPTY shell, which draws few controls and
   no results, so the worst layout on a phone is the one this leg could not see. Row
   `2026-11-08-the-export-bar-takes-a-fifth-of-a-phone-screen`: measured at 375 x 667 under mobile
   emulation, with the app populated, the export bar stood 183 to 250 px tall, which is 27 to 38 %
   of the screen, because its 5 to 8 children WRAPPED over three or four rows. OxyDex docked its bar
   at a hand-typed 60px under a phone nav 124 px tall and covered 64 px of the nav buttons.
   ans-design.css §30 takes the wrapping away and docks the bar on `--dex-export-dock`.
   THE CRITERION IS PRE-STATED: one row of 44 px targets plus its padding fits inside 96 px, and a
   bar that docks correctly overlaps its nav by 0 px. The share of the screen is LOGGED, not
   asserted — the rig and the CI runner fall back to different system faces, so a row's height
   need not match across the two, and 96 px is the bound either way.
   A page that draws no bar is COUNTED AND NAMED, never passed over (CLAUDE.md §∅): CPAPDex and
   MotionDex draw none, which `briefs/EXPORT-PATH-UNREACHABLE-2026-08-01-BRIEF.md` §3 already
   records. The floor below is the anti-vacuity proof — a run that measured fewer bars than that
   constrained nothing. */
const MOBILE_BAR_MAX_PX = 96;
/* 1, and not 7: ECGDex, PpgDex, PulseDex, CPAPDex, OxyDex, HRVDex and GlucoDex keep their exports in a menu, so they dock no bar. EEGDex and
   MotionDex have such a menu too. `shellCensus` opens each menu. */
const MOBILE_BAR_SEEN_FLOOR = 1;
const MOBILE_SHELL_SEEN_FLOOR = 9;
const MOBILE_SHELL_INK_FLOOR = 500;
const MOBILE_LATE_CANVASES = ['gluCanvas', 'gluMini'];
let lateCanvases = 0;
/* WAIT FOR THE BAR, NEVER FOR A FIXED SPAN. The first form of this leg clicked `#genBtn` and slept
   1500 ms. The rig drew all 7 bars inside that span and the CI runner drew 6, so the leg reded on
   its own anti-vacuity floor with OxyDex in the absent list (run 42996603653). A fixed span measures
   the HOST, not the layout. The poll below asks the page itself, every 250 ms, until the bar is
   visible, and then settles for one frame budget.
   MEASURED ON THE RIG, time from the click to a visible bar: HRVDex 6 ms, Integrator 15 ms,
   GlucoDex 253 ms, PpgDex 549 ms, ECGDex 694 ms, PulseDex 947 ms, OxyDex 950 ms. OxyDex is the
   slowest of the seven, which is the one the 1500 ms span lost on the runner. The same wait written
   as `page.waitForFunction` timed out at 15000 ms on 4 of the 7 pages here, so the poll is an
   explicit `evaluate`. A page that still draws none is named with the reason it drew none. */
const MOBILE_BAR_DRAW_MS = 15000;
const MOBILE_BAR_POLL_MS = 250;
const MOBILE_BAR_SETTLE_MS = 400;
/* THE TEXT FLOOR. Row `2026-11-08-sub-12-px-text-is-unchanged-since-july`: measured at 375 x 667
   under mobile emulation with each app populated, 2684 readable nodes drew text under 12 px, which
   is the iOS legibility floor and the row's own bound. `ans-design.css` §31 raises the class names
   that measured STRICTLY under it on every page that draws them.
   THE CRITERION IS PRE-STATED: zero visible nodes of a TARGETED class under 12 px. The targeted set
   is DERIVED from the sheet's own selector list, never a hand copy here — a class added to §31 is
   judged on the next run, and a selector list that changes shape reds instead of narrowing the
   population in silence.
   The REMAINDER — every other readable node under the floor — is logged and not asserted. It holds
   the four classes measured on both sides of the floor (`.btn`, `.sb-item`, `.theme-toggle`,
   `.st-note`), which a flat token would SHRINK, and the three declared exclusions: chart-axis labels
   inside `svg`, dense `td`/`th` cells, and the `dxl-` licensing stamp that
   `licensing/dex-license.css` owns.
   The seen floor is the anti-vacuity proof — a run that measured fewer targeted nodes than that
   constrained nothing. MEASURED on the rig over the 12 pages: 1446 targeted nodes, of which
   ECGDex draws 657 and GlucoDex 247, against a remainder of 1310. The floor sits near half of
   that, so a run that lost several pages' content reds here rather than reporting a clean sweep
   of what it never drew. A §31 rule beaten by a per-app `!important` at higher specificity is exactly
   what it catches: OxyDex's own §5 block held `.readiness-subscore .rs-label` at 11 px that way, and
   the block's `html .rs-label` lost to it. */
const MOBILE_TEXT_FLOOR_PX = 12;
const MOBILE_TEXT_SEEN_FLOOR = 700;
const MOBILE_TEXT_CLASSES = (() => {
  const css = readFileSync('ans-design.css', 'utf8');
  const i = css.indexOf('/* TEXT-FLOOR-BLOCK v1');
  const j = css.indexOf('/* END TEXT-FLOOR-BLOCK */');
  if (i < 0 || j < 0) return null;
  const blk = css.slice(i, j);
  const o = blk.indexOf('{');
  const c = blk.indexOf('{', o + 1);
  if (o < 0 || c < 0) return null;
  const parts = blk
    .slice(o + 1, c)
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
  if (!parts.length || !parts.every((x) => /^html \.[A-Za-z][\w-]*$/.test(x))) return null;
  return [...new Set(parts.map((x) => x.replace(/^html \./, '')))];
})();

/* THE PAGE SWITCH of an app with a menu. Each entry of the phone rail must open its own page, show
   that page and no other, and hold the device width: a wide block on a hidden page is invisible to
   the width check on the first page. Then the export menu must open inside the screen. The page is
   left with every block visible, so the text census below reads all of it. */
/* THE PRINT. Each block prints below the title of the first page that shows it, a chart keeps its label
   size at the width of the paper, no control prints, and the screen gets its order back. */
async function printCensus(page, reducedMotion = null) {
  const faults = [],
    size = page.viewportSize();
  const order = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('main [data-view], main .dx-print-title')]
        .map((e) => `${e.id || e.textContent.trim().slice(0, 20)}<${e.parentElement.id || e.parentElement.dataset.view || ''}`)
        .join('|')
    );
  await page.emulateMedia({ reducedMotion }); // with "reduce", each size has a transition of 0.01 ms on the screen
  await page.setViewportSize({ width: 1680, height: 1200 }); // the report is printed from a desk screen
  await page.waitForTimeout(MOBILE_BAR_SETTLE_MS);
  const before = await order();
  /* OxyDex draws one card again when its network has the stages. A card that comes in the print is not in the lists. */
  for (const t0 = Date.now(); Date.now() - t0 < 60000 && (await page.evaluate(() => /scoring this night/.test(document.querySelector('main').textContent))); )
    await page.waitForTimeout(MOBILE_BAR_POLL_MS);
  const lists = () => page.evaluate(() => [...document.querySelectorAll('main details > summary')].map((s) => `${s.parentElement.open} ${s.textContent}`).join('|'));
  const listsBefore = await lists();
  const focusFrom = await page.evaluate(() => {
    const e = document.querySelector('main .tl-b');
    if (e) e.focus();
    return document.activeElement.id;
  });
  /* The scale is read at once: the observer corrects it after the size changes here, and a real print gives it no time. */
  await page.evaluate(() => {
    /* A block that stands after its page on the screen prints after the own blocks of that page. */
    const loose = [...document.querySelectorAll('main [data-view]')].filter((e) => !e.closest('.dx-page') && !e.querySelector('[data-view]')),
      ends = [...document.querySelectorAll('main .dx-page')].map((s) => [s, s.lastElementChild]);
    const behind = new Map(loose.map((e) => [e, ends.filter(([s]) => s.compareDocumentPosition(e) & 4)]));
    window.dispatchEvent(new Event('beforeprint'));
    window.__printEarly = loose.filter((e) => behind.get(e).some(([s, end]) => s.contains(e) && !(end.compareDocumentPosition(e) & 4))).map((e) => e.id || `${e.className} ${e.dataset.view}`);
    window.__printK = [...document.querySelectorAll('main svg.dx-fit')].map((s) => [s, parseFloat(s.style.getPropertyValue('--k'))]);
    window.__printH = [...document.querySelectorAll('main canvas')].map((c) => [c, c.getBoundingClientRect().height, c.getBoundingClientRect().width]);
  });
  await page.emulateMedia({ media: 'print' });
  await page.setViewportSize({ width: 718, height: 1046 }); // A4 at 96 px per inch, inside the margins of the browser
  const r = await page.evaluate(() => {
    const main = document.querySelector('main'),
      drawn = (e) => e.getClientRects().length > 0,
      right = main.getBoundingClientRect().right + 1,
      out = window.__printEarly.map((n) => `${n} prints before the blocks of its page, and it stands after them on the screen`);
    for (const e of main.querySelectorAll('[data-view]'))
      if (!e.matches('.dx-page') && !e.querySelector('[data-view]') && e.matches('.card, :has(.card, .ov-tile, svg, table), #nightNotes') && drawn(e) && !e.closest('.dx-page'))
        out.push(`${e.id || e.className} prints outside each page`);
    for (const e of main.querySelectorAll('.tl-b, .sb-btn, .hx-btn, .xload-btn, .nb-bar, #dex-forget-btn')) if (drawn(e)) out.push(`the control ${e.id || e.className} prints`);
    for (const e of main.querySelectorAll('.card, .ov-tile, table')) if (drawn(e) && e.getBoundingClientRect().right > right) out.push(`${e.id || e.className || e.tagName} is wider than the paper`);
    for (const [s, k] of window.__printK) {
      const m = drawn(s) ? s.getScreenCTM() : null;
      if (m && Math.abs(m.d / k - 1) > 0.05) out.push(`a chart in ${s.closest('[id]').id} was measured at ${k} and prints at ${m.d.toFixed(2)}`);
    }
    /* The letters of a canvas are part of its picture, so a canvas that changes its shape prints flat letters.
       A canvas with `data-plain` holds colors and no letters. The unit group of its file proves that. */
    for (const [c, h, w] of window.__printH) {
      const b = c.getBoundingClientRect();
      if (b.height && c.clientWidth !== c.offsetWidth) out.push(`${c.id} has a border on paper, so its picture does not stand above its marks`);
      if (c.hasAttribute('data-plain')) continue;
      if (b.height && (Math.abs(b.height / h - 1) > 0.05 || Math.abs(b.width / w - 1) > 0.05))
        out.push(`${c.id} was drawn at ${Math.round(w)} × ${Math.round(h)} and prints at ${Math.round(b.width)} × ${Math.round(b.height)}`);
    }
    for (const s of main.querySelectorAll('.acc-details > summary, .sq-sc-more > summary'))
      if (drawn(s) && /\bshow\b/i.test(s.textContent)) out.push(`a title asks the reader to open a list: ${s.textContent.trim().slice(0, 40)}`);
    for (const d of main.querySelectorAll('.acc-details:not([open])')) if (drawn(d)) out.push('a closed list prints without its rows');
    /* One example night draws no table of nights, so a made-up table of 14 columns and one absent night stands in. */
    if (window.ECGNights && window.ECGNights.fold) {
      const cols = 14,
        max = window.ECGNights.PAPER_COLS,
        box = document.createElement('div'),
        row = (t) => `<tr>${Array.from({ length: cols }, (_, i) => `<${t}>${i}</${t}>`).join('')}</tr>`;
      box.innerHTML = `<table><thead>${row('th')}</thead><tbody>${row('td')}<tr><td colspan="${cols}">no night</td></tr></tbody></table>`;
      window.ECGNights.fold(box);
      const parts = [...box.querySelectorAll('table')],
        seen = parts.flatMap((p) => [...p.rows[1].cells].slice(1).map((c) => c.textContent)).join();
      if (seen !== Array.from({ length: cols - 1 }, (_, i) => i + 1).join() || parts.some((p) => p.rows[0].cells.length > max + 1 || p.rows[1].cells[0].textContent !== '0' || p.rows.length !== 3))
        out.push(`the table of the nights prints the columns ${seen}`);
    }
    /* MotionDex draws its charts with boxes and not with SVG, so nothing sets a scale. Each one must stand on the paper with its shapes. */
    const boxes = [...main.querySelectorAll('.mx-fr')].filter(drawn);
    for (const e of boxes) {
      const name = e.getAttribute('aria-label');
      if (e.getBoundingClientRect().right > right) out.push(`the chart ${name} is wider than the paper`);
      if (![...e.querySelectorAll('.mx-fp b, .mx-fp svg path')].some((n) => n.getBoundingClientRect().width > 0)) out.push(`the chart ${name} prints with no shape`);
    }
    /* CPAPDex writes its labels as page text over a chart, so no chart of it has a scale to measure. Such an
       app passes only when a chart prints and no chart holds letters. */
    const plain = [...main.querySelectorAll('.dx-page svg:not(.ic)')].filter(drawn);
    return { out, charts: window.__printK.length + boxes.length, plain: plain.length, letters: plain.filter((v) => v.querySelector('text')).length };
  });
  if (!r.charts && (!r.plain || r.letters)) faults.push(`no chart to measure in the print: ${r.plain} chart(s) print, and ${r.letters} of them hold letters`);
  faults.push(...new Set(r.out));
  await page.emulateMedia({ media: null, reducedMotion: null });
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  if ((await order()) !== before) faults.push('the screen does not get its order back after the print');
  if ((await lists()) !== listsBefore) faults.push('a list does not close again after the print');
  const focusTo = await page.evaluate(() => document.activeElement.id);
  if (focusTo !== focusFrom) faults.push(`the focus moves from ${focusFrom} to ${focusTo || 'nothing'} in the print`);
  await page.setViewportSize(size);
  await page.waitForTimeout(MOBILE_BAR_SETTLE_MS);
  return faults;
}

async function shellCensus(page) {
  const faults = [];
  let ready = false;
  for (const t0 = Date.now(); !ready && Date.now() - t0 < MOBILE_BAR_DRAW_MS; ) {
    ready = await page.evaluate(() => document.body.classList.contains('has-data') && !document.body.classList.contains('is-loading'));
    if (!ready) await page.waitForTimeout(MOBILE_BAR_POLL_MS);
  }
  if (!ready) return { pages: 0, faults: [`no example night within ${MOBILE_BAR_DRAW_MS} ms`] };
  const keys = await page.evaluate(() => [...document.querySelectorAll('.mobile-nav a[data-page]')].map((a) => a.dataset.page));
  if (!keys.length) faults.push('the phone rail has no entry');
  for (const key of keys) {
    const r = await page.evaluate((k) => {
      const a = document.querySelector(`.mobile-nav a[data-page="${k}"]`);
      a.click();
      const shown = [...document.querySelectorAll('.dx-page')].filter((s) => getComputedStyle(s).display !== 'none').map((s) => s.dataset.view);
      const box = a.getBoundingClientRect();
      return { dx: document.body.dataset.dx, shown, title: document.getElementById('dxTitle').textContent, current: a.getAttribute('aria-current'), drawn: box.width > 0 && box.height > 0 };
    }, key);
    await page.waitForTimeout(MOBILE_BAR_POLL_MS);
    const iw = await page.evaluate(() => window.innerWidth);
    /* A page can have more than one section, and a section can stand on more than one page. */
    const own = r.shown.length > 0 && r.shown.every((v) => (v || '').split(/\s+/).includes(key));
    if (r.dx !== key || !own) faults.push(`the entry ${key} opens ${r.dx} and shows [${r.shown.join(', ')}]`);
    if (!r.title || r.current !== 'page') faults.push(`the entry ${key} is not marked as the open page`);
    if (!r.drawn) faults.push(`the entry ${key} is hidden`);
    if (iw !== MOBILE_W) faults.push(`the page ${key} needs ${iw} px`);
  }
  /* The data came while another page was open. The canvas charts of GlucoDex must draw when their page opens,
     with no size change. This stands before the size change below, which would draw them. */
  for (const id of MOBILE_LATE_CANVASES) {
    const got = await page.evaluate(async (c) => {
      const cv = document.getElementById(c);
      if (!cv) return null;
      const key = cv.closest('.dx-page').dataset.view;
      document.querySelector(`.mobile-nav a[data-page="${key}"]`).click();
      await new Promise((r) => setTimeout(r, 300));
      const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
      let n = 0;
      for (let i = 3; i < d.length; i += 4) if (d[i]) n++;
      return { key, n, w: cv.width, h: cv.height };
    }, id);
    if (!got) continue;
    lateCanvases++;
    if (!(got.n > MOBILE_SHELL_INK_FLOOR)) faults.push(`${id} has ${got.n} drawn pixel(s) in ${got.w} × ${got.h} when the page ${got.key} opens after a load`);
  }
  /* A chart that is on a hidden page while the window changes size must draw again when its page opens. */
  const size = page.viewportSize();
  await page.evaluate(() => document.querySelector('.mobile-nav a[data-page="files"]').click());
  await page.setViewportSize({ width: MOBILE_W + 40, height: size.height });
  await page.waitForTimeout(MOBILE_BAR_SETTLE_MS);
  await page.setViewportSize(size);
  await page.waitForTimeout(MOBILE_BAR_SETTLE_MS);
  const canvas = await page.evaluate(() => !!document.getElementById('ecgCanvas'));
  const chartPage = canvas ? 'night' : keys[0];
  await page.evaluate((k) => document.querySelector(`.mobile-nav a[data-page="${k}"]`).click(), chartPage);
  await page.waitForTimeout(MOBILE_BAR_SETTLE_MS);
  /* An app that draws in SVG has no pixels to count, so its first page must show a chart with drawn
     shapes and a size of its own. The icons are not charts. */
  const vector = canvas
    ? null
    : await page.evaluate(
        (floor) =>
          [...document.querySelectorAll('.dx-page svg:not(.ic)')].filter((v) => {
            const b = v.getBoundingClientRect();
            return b.width >= floor && b.height > 0 && [...v.querySelectorAll('path,rect,line,polyline,circle')].some((n) => n.getBoundingClientRect().width > 0);
          }).length,
        MOBILE_W / 2
      );
  if (vector === 0) faults.push(`the page ${chartPage} has no drawn chart after a size change on another page`);
  const ink = await page.evaluate(() => {
    const c = document.getElementById('ecgCanvas');
    if (!c || !c.width || !c.height) return 0;
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i]) n++;
    return n;
  });
  if (canvas && !(ink > MOBILE_SHELL_INK_FLOOR)) faults.push(`the ECG chart has ${ink} drawn pixel(s) after a size change on another page`);
  for (const motion of [null, 'reduce']) for (const f of await printCensus(page, motion)) faults.push(`print${motion ? ' with reduced motion' : ''}: ${f}`);
  /* A broken escape in the address names no section. The menu must still start. The context is new, because
     HRVDex keeps its rows in the browser and would open its first page on them. */
  const fresh = await page.context().browser().newContext();
  const broken = await fresh.newPage();
  await broken.goto(`${page.url().split('#')[0]}#%`, { waitUntil: 'load', timeout: 60000 });
  await broken.waitForTimeout(MOBILE_BAR_SETTLE_MS);
  const start = await broken.evaluate(() => document.body.dataset.dx || null);
  await fresh.close();
  if (start !== 'files') faults.push(`the address #% opens ${start}, not the page of the files`);
  const box = await page.evaluate(() => {
    document.getElementById('dxExportBtn').click();
    const b = document.getElementById('exportBar').getBoundingClientRect();
    const out = { left: Math.round(b.left), right: Math.round(b.right), h: Math.round(b.height) };
    document.getElementById('dxExportBtn').click();
    document.body.dataset.dx = 'all';
    return out;
  });
  if (!(box.h > 0 && box.left >= 0 && box.right <= MOBILE_W)) faults.push(`the export menu opens at ${box.left} to ${box.right} px, height ${box.h}`);
  return { pages: keys.length, faults };
}
/* THE LEFT EDGE OF EACH AXIS LABEL. The shell keeps chart text at one size on the screen, so a small card makes each letter
   wide in the units of its chart. A fixed left room then cut "100.0" to "00.0" and "−1.00" to "1.00", which is a wrong
   number. A label is whole when its box starts and ends inside the box of its chart. The control moves one label out of its
   chart and must be seen; the floor keeps a page with no charts from a pass. */
const AXIS_PAGES = ['OxyDex.html'];
const AXIS_WIDTHS = [360, 390, 1440];
const AXIS_LABEL_FLOOR = 60;
/* The system face of the CI runner is wider than the face of the rig. A label was whole on the rig and cut in CI. */
const AXIS_FACE = '"DejaVu Sans", Verdana, sans-serif';
async function axisCensus() {
  for (const p of AXIS_PAGES)
    for (const width of AXIS_WIDTHS) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      try {
        await page.goto(`${BASE}/${encodeURI(p)}`, { waitUntil: 'load', timeout: 60000 });
        await page.evaluate(() => document.getElementById('genBtn').click());
        let ready = false;
        for (const t0 = Date.now(); !ready && Date.now() - t0 < MOBILE_BAR_DRAW_MS; ) {
          ready = await page.evaluate(() => document.body.classList.contains('has-data') && !document.body.classList.contains('is-loading'));
          if (!ready) await page.waitForTimeout(MOBILE_BAR_POLL_MS);
        }
        const keys = await page.evaluate(() => [...new Set([...document.querySelectorAll('a[data-page]')].map((a) => a.dataset.page))]);
        const read = () =>
          page.evaluate((face) => {
            const out = { seen: 0, cut: [] };
            for (const t of document.querySelectorAll('main svg[viewBox] text')) {
              t.style.setProperty('font-family', face, 'important');
              const a = t.getBoundingClientRect();
              if (!a.width) continue;
              const s = t.ownerSVGElement.getBoundingClientRect();
              out.seen++;
              if (a.left < s.left - 1 || a.right > s.right + 1) out.cut.push(t.textContent);
            }
            return out;
          }, AXIS_FACE);
        let seen = 0;
        const cut = [];
        let control = false;
        for (const key of keys) {
          await page.evaluate((k) => {
            window.DexUI.show(k);
            for (const d of document.querySelectorAll('main details')) d.open = true;
          }, key);
          await page.waitForTimeout(MOBILE_BAR_SETTLE_MS);
          const r = await read();
          seen += r.seen;
          cut.push(...r.cut.map((x) => `${key} "${x}"`));
          if (control || !r.seen) continue;
          await page.evaluate(() => {
            const t = [...document.querySelectorAll('main svg[viewBox] text')].find((x) => x.getBoundingClientRect().width > 0);
            t.dataset.x = t.getAttribute('x');
            t.setAttribute('x', '-9');
          });
          control = (await read()).cut.length > r.cut.length;
          await page.evaluate(() => {
            const t = document.querySelector('main svg text[data-x]');
            t.setAttribute('x', t.dataset.x);
          });
        }
        say(`   · axis labels · ${p} at ${width} px · ${seen} label(s) on ${keys.length} page(s), ${cut.length} cut`);
        if (!control) FAILS.push(`mobile-viewport: ${p} axis labels at ${width} px — the moved label was not seen, so the check examined nothing`);
        /* NO TEXT IS WIDER THAN ITS BOX, with each fold open, at the deepest level. A file name can stay short. */
        await page.evaluate(() => document.querySelector('.mode-btn[data-mode="research"]').click());
        const short = () =>
          page.evaluate(() => {
            const out = { seen: 0, cut: [] };
            for (const d of document.querySelectorAll('main details')) d.open = true;
            for (const e of document.querySelectorAll('main *')) {
              if (e.closest('svg, .ndh-file, select, input') || !e.clientWidth || ![...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim())) continue;
              out.seen++;
              if (getComputedStyle(e).overflowX !== 'visible' && e.scrollWidth > e.clientWidth + 1) out.cut.push(`${e.className} "${e.textContent.trim().slice(0, 40)}"`);
            }
            return out;
          });
        let words = 0;
        const less = [];
        for (const key of keys) {
          await page.evaluate((k) => window.DexUI.show(k), key);
          const r = await short();
          words += r.seen;
          less.push(...r.cut.map((x) => `${key} ${x}`));
          const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
          if (over > 0) FAILS.push(`mobile-viewport: ${p} at ${width} px — the page ${key} is ${over} px too wide`);
        }
        const blind = await page
          .evaluate(() => {
            const e = document.createElement('div');
            e.style.cssText = 'width:20px;overflow:hidden;white-space:nowrap';
            e.textContent = 'a control text that has no room';
            document.querySelector('main').prepend(e);
          })
          .then(short);
        if (!blind.cut.some((x) => x.includes('a control text'))) FAILS.push(`mobile-viewport: ${p} text width at ${width} px — the control text was cut and the check did not see it`);
        say(`   · text width · ${p} at ${width} px · ${words} text(s), ${less.length} cut`);
        if (words < AXIS_LABEL_FLOOR) FAILS.push(`mobile-viewport: ${p} text width at ${width} px — ${words} text(s) against a floor of ${AXIS_LABEL_FLOOR}`);
        if (less.length) FAILS.push(`mobile-viewport: ${p} text width at ${width} px — wider than the box: ${[...new Set(less)].slice(0, 8).join(', ')}`);
        if (seen < AXIS_LABEL_FLOOR) FAILS.push(`mobile-viewport: ${p} axis labels at ${width} px — ${seen} label(s) against a floor of ${AXIS_LABEL_FLOOR}`);
        if (cut.length) FAILS.push(`mobile-viewport: ${p} axis labels at ${width} px — cut at the edge of the chart: ${cut.slice(0, 6).join(', ')}`);
      } finally {
        await page.close();
      }
    }
}
async function gateMobileViewport() {
  const barSeen = [];
  const shellSeen = [];
  const barAbsent = [];
  let textSeen = 0;
  let textRemainder = 0;
  say(`▸ mobile-viewport · ${MOBILE_PAGES.length} pages at ${MOBILE_W} px, mobile emulation …`);
  const mctx = await browser.newContext({ viewport: { width: MOBILE_W, height: 667 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  try {
    /* THE CONTROL. A 900 px box on a page this leg writes itself. Under mobile emulation the layout
       viewport grows to hold it, so `innerWidth` reads well over MOBILE_W. Without the emulation the
       viewport stays at MOBILE_W and this reds — which is the only thing standing between an empty
       baseline and a leg that asserts nothing. */
    const ctlPage = await mctx.newPage();
    await ctlPage.setContent('<!doctype html><meta name="viewport" content="width=device-width"><body style="margin:0"><div style="width:900px;height:20px"></div></body>');
    const ctlIw = await ctlPage.evaluate(() => window.innerWidth);
    await ctlPage.close();
    say(`   · control · a 900 px box reads innerWidth ${ctlIw}`);
    if (ctlIw <= MOBILE_W)
      FAILS.push(`mobile-viewport: the control planted a 900 px box and innerWidth stayed ${ctlIw}, so the mobile emulation did not apply and every page below passed over nothing`);
    for (const p of MOBILE_PAGES) {
      const page = await mctx.newPage();
      let m = null;
      let bar = null;
      let barWhy = 'the page did not render';
      let barMs = null;
      let text = null;
      let shell = null;
      try {
        await page.goto(`${BASE}/${encodeURI(p)}`, { waitUntil: 'load', timeout: 60000 });
        m = await page.evaluate((dev) => {
          /* An element counts as wide by its RECT or by its own `scrollWidth`: CPAPDex's card holds a
             table whose rect is clipped to the device while its content is 522 px, and a scan that
             read rects alone named nothing on the one page whose defect is a defeated scroller. */
          const over = [];
          for (const el of document.querySelectorAll('body *')) {
            const b = el.getBoundingClientRect();
            const w = Math.max(b.width, el.scrollWidth || 0);
            if (w > dev + 1 && (b.height > 0 || (el.scrollWidth || 0) > dev + 1)) over.push({ el, w });
          }
          /* NAME THE INNERMOST OFFENDERS. Every container of a wide element is wide too, so a list
             sorted by width hands the reader `BODY` and `DIV#app` and never the cause. An element
             whose own children all fit IS the cause. */
          const set = new Set(over.map((o) => o.el));
          const leaves = over.filter((o) => ![...o.el.children].some((c) => set.has(c)));
          const name = (el) => {
            const cls = typeof el.className === 'string' && el.className.trim() ? `.${el.className.trim().split(/\s+/)[0]}` : '';
            return `${el.tagName}${el.id ? `#${el.id}` : ''}${cls}`;
          };
          return { iw: window.innerWidth, nOver: over.length, wide: leaves.slice(0, 3).map((o) => `${name(o.el)}(${Math.round(o.w)})`) };
        }, MOBILE_W);
        /* POPULATE, THEN MEASURE. `#genBtn` draws the synthetic night most apps ship, and EEGDex names
           the same button `#egDemo`; a page without either is named in the absent list below rather than skipped. */
        const populated = await page.evaluate(() => {
          const g = document.querySelector('#genBtn, #egDemo, #demoBtn, #mxDemo');
          if (!g) return false;
          g.click();
          return true;
        });
        if (!populated) barWhy = 'it ships no #genBtn, #demoBtn or #mxDemo to draw a synthetic night';
        const menu = await page.evaluate(() => !!document.querySelector('a[data-page]'));
        if (menu) {
          shell = await shellCensus(page);
          barWhy = 'its exports are in a menu, which the page-switch check opens';
        } else if (populated) {
          const t0 = Date.now();
          let drawn = false;
          while (Date.now() - t0 < MOBILE_BAR_DRAW_MS) {
            drawn = await page.evaluate(() => {
              for (const el of document.querySelectorAll('#exportBar, .export-bar')) {
                const r = el.getBoundingClientRect();
                if (r.width > 0 && r.height > 0) return true;
              }
              return false;
            });
            if (drawn) break;
            await page.waitForTimeout(MOBILE_BAR_POLL_MS);
          }
          if (drawn) {
            barMs = Date.now() - t0;
            await page.waitForTimeout(MOBILE_BAR_SETTLE_MS);
          } else {
            barWhy = `no visible export bar within ${MOBILE_BAR_DRAW_MS} ms of the click`;
          }
        }
        bar = await page.evaluate(() => {
          const vis = (el) => {
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0 ? r : null;
          };
          const pick = (sel) => {
            for (const el of document.querySelectorAll(sel)) {
              const r = vis(el);
              if (r) return { el, r };
            }
            return null;
          };
          const b = pick('#exportBar, .export-bar');
          if (!b) return { h: null };
          const n = pick('.mobile-nav, #mobileNav, nav.mobile-nav');
          /* ROWS, not children: the defect is WRAPPING, so count the distinct top edges of the
             visible children. One row is the fix; three or four rows is the row's measurement. */
          const tops = new Set();
          for (const c of b.el.children) {
            const r = vis(c);
            if (r) tops.add(Math.round(r.top));
          }
          return {
            h: Math.round(b.r.height),
            share: Math.round((b.r.height / window.innerHeight) * 1000) / 10,
            rows: tops.size,
            kids: b.el.children.length,
            nav: n ? Math.round(n.r.height) : null,
            overlap: n ? Math.max(0, Math.round(b.r.bottom - n.r.top)) : null
          };
        });
        text = await page.evaluate(
          ({ classes, floor }) => {
            /* ONE PASS, TWO POPULATIONS. A node counts as readable when it holds its own
               non-whitespace text and draws a box. The three exclusions each carry a reason and
               are counted, so an absent measurement never reads as a clean one. */
            const out = { seen: 0, under: [], remainder: 0, excluded: { svg: 0, cell: 0, stamp: 0 } };
            for (const el of document.querySelectorAll('body *')) {
              const tag = el.tagName;
              if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'TITLE' || tag === 'OPTION') continue;
              let own = false;
              for (const n of el.childNodes) {
                if (n.nodeType === 3 && n.nodeValue && n.nodeValue.trim()) {
                  own = true;
                  break;
                }
              }
              if (!own) continue;
              const r = el.getBoundingClientRect();
              if (!(r.width > 0 && r.height > 0)) continue;
              const px = Number.parseFloat(getComputedStyle(el).fontSize);
              if (!Number.isFinite(px) || px >= floor) continue;
              if (el.closest('svg')) {
                out.excluded.svg++;
                continue;
              }
              if (tag === 'TD' || tag === 'TH') {
                out.excluded.cell++;
                continue;
              }
              if (typeof el.className === 'string' && /\bdxl-/.test(el.className)) {
                out.excluded.stamp++;
                continue;
              }
              const hit = classes.find((c) => el.classList.contains(c));
              if (hit) out.under.push(`.${hit}@${Math.round(px * 10) / 10}px`);
              else out.remainder++;
            }
            /* AND THE TARGETED POPULATION, whatever its size: a page that draws none of these
               classes must not read as a page with none under the floor. */
            for (const c of classes) {
              for (const el of document.querySelectorAll(`.${c}`)) {
                const r = el.getBoundingClientRect();
                if (r.width > 0 && r.height > 0) out.seen++;
              }
            }
            return out;
          },
          { classes: MOBILE_TEXT_CLASSES || [], floor: MOBILE_TEXT_FLOOR_PX }
        );
      } catch (e) {
        /* A page that did not render is COUNTED and named, never passed over (CLAUDE.md §∅). */
        FAILS.push(`mobile-viewport: ${p} did not render at ${MOBILE_W} px — ${((e && e.message) || String(e)).split('\n')[0]}`);
      }
      await page.close();
      if (!m) continue;
      const listed = MOBILE_OVERFLOW_BASELINE.includes(p);
      /* The offender list prints only for a page that GREW. A page holding at the device width can
         still hold a wide element on purpose: HRVDex's phone nav strip measures 725 px inside a
         375 px viewport and scrolls there. Printing those beside a pass reads as a defect. */
      const grew = m.iw !== MOBILE_W;
      say(`   ${grew ? '!' : '·'} ${p} innerWidth ${m.iw}${listed ? ' (baselined)' : ''}${grew && m.wide.length ? ` — ${m.wide.join(' ')} of ${m.nOver} wide` : ''}`);
      if (m.iw > MOBILE_W && !listed)
        FAILS.push(
          `mobile-viewport: ${p} needs ${m.iw} px at a ${MOBILE_W} px device, so its layout viewport grew and a phone draws it scaled or clipped. Widest: ${m.wide.join(' ') || `no single element over ${MOBILE_W} px`}`
        );
      if (m.iw === MOBILE_W && listed) FAILS.push(`mobile-viewport: ${p} now holds at ${MOBILE_W} px — delete it from MOBILE_OVERFLOW_BASELINE, which may only shrink`);
      if (m.iw < MOBILE_W) FAILS.push(`mobile-viewport: ${p} reads innerWidth ${m.iw} under a ${MOBILE_W} px device, which no layout produces — the emulation did not apply`);
      if (shell) {
        shellSeen.push(p);
        say(`     page switch · ${shell.pages} page(s) opened, ${shell.faults.length} fault(s)`);
        for (const f of shell.faults) FAILS.push(`mobile-viewport: ${p} page switch — ${f}`);
      }
      if (text) {
        textSeen += text.seen;
        textRemainder += text.remainder;
        const ex = text.excluded;
        say(
          `     text floor · ${text.seen} targeted node(s), ${text.under.length} under ${MOBILE_TEXT_FLOOR_PX} px${text.under.length ? `: ${[...new Set(text.under)].slice(0, 6).join(' ')}` : ''} · remainder ${text.remainder} · excluded svg ${ex.svg} / cell ${ex.cell} / stamp ${ex.stamp}`
        );
        if (text.under.length)
          FAILS.push(
            `mobile-viewport: ${p} draws ${text.under.length} visible node(s) of a §31 class under ${MOBILE_TEXT_FLOOR_PX} px at ${MOBILE_W} x 667 — ${[...new Set(text.under)].join(' ')}. A per-app rule beat the floor on specificity; raise that declaration to var(--dex-text-floor, 12px) (ans-design.css §31)`
          );
      }
      if (!bar || bar.h === null) {
        barAbsent.push(`${p} (${barWhy})`);
        continue;
      }
      barSeen.push(p);
      say(
        `     export bar ${bar.h} px (${bar.share} % of the screen) · ${bar.rows} row(s) of ${bar.kids} child(ren) · nav ${bar.nav === null ? 'none' : `${bar.nav} px`} · overlap ${bar.overlap === null ? 'n/a' : `${bar.overlap} px`} · drawn after ${barMs} ms`
      );
      if (bar.h > MOBILE_BAR_MAX_PX)
        FAILS.push(
          `mobile-viewport: ${p} populated draws a ${bar.h} px export bar at ${MOBILE_W} x 667, ${bar.share} % of the screen, over ${bar.rows} row(s) of ${bar.kids} child(ren) — the floor is ${MOBILE_BAR_MAX_PX} px (ans-design.css §30)`
        );
      if (bar.overlap !== null && bar.overlap > 0)
        FAILS.push(`mobile-viewport: ${p} populated docks its export bar over its own ${bar.nav} px phone nav by ${bar.overlap} px — raise --dex-export-dock for this app (ans-design.css §30)`);
    }
    say(`   · export bar · ${barSeen.length} page(s) measured${barAbsent.length ? `, ${barAbsent.length} drew none: ${barAbsent.join(', ')}` : ''}`);
    if (shellSeen.length < MOBILE_SHELL_SEEN_FLOOR)
      FAILS.push(`mobile-viewport: ${shellSeen.length} page(s) have a page menu against a floor of ${MOBILE_SHELL_SEEN_FLOOR}, so the page-switch check examined nothing`);
    if (lateCanvases !== MOBILE_LATE_CANVASES.length)
      FAILS.push(`mobile-viewport: ${lateCanvases} of ${MOBILE_LATE_CANVASES.length} canvas charts were looked at after a load, so the check examined less than it names`);
    if (barSeen.length < MOBILE_BAR_SEEN_FLOOR)
      FAILS.push(
        `mobile-viewport: only ${barSeen.length} page(s) drew an export bar at ${MOBILE_W} px against a floor of ${MOBILE_BAR_SEEN_FLOOR}, so the bar assertions constrained almost nothing — ${barAbsent.join(', ') || 'no page named'}`
      );
    if (!MOBILE_TEXT_CLASSES)
      FAILS.push(
        'mobile-viewport: ans-design.css TEXT-FLOOR-BLOCK did not yield a selector list of the form `html .class`, so the text floor examined NOTHING — fix the block or this read (ans-design.css §31)'
      );
    else {
      say(`   · text floor · ${MOBILE_TEXT_CLASSES.length} class(es) from the sheet · ${textSeen} targeted node(s) measured · remainder under the floor ${textRemainder}`);
      if (textSeen < MOBILE_TEXT_SEEN_FLOOR)
        FAILS.push(
          `mobile-viewport: only ${textSeen} targeted node(s) were measured against a floor of ${MOBILE_TEXT_SEEN_FLOOR}, so the text-floor assertion constrained almost nothing (ans-design.css §31)`
        );
    }
  } finally {
    await mctx.close();
  }
  await axisCensus();
}

// NN_ONLY=1 → run just the fast no-network gate (its own lightweight workflow, on every push);
// default → run all three (rides the on-demand browser-gates workflow).
/* §3d — each leg records its own FAILS delta and whether it threw; the object is built from these. */
const LEG_RESULTS = [];
async function leg(name, fn) {
  const before = FAILS.length;
  let threw = null;
  try {
    await fn();
  } catch (e) {
    threw = (e && e.message) || String(e);
    FAILS.push(name + ': threw — ' + threw);
  }
  LEG_RESULTS.push({ name, fails: FAILS.slice(before), threw });
}
let selectedBy = null;
if (process.env.NN_ONLY) {
  selectedBy = 'NN_ONLY=1';
  await leg(LEGS[2], gateNoNetwork);
} else if (process.env.SEAL_ONLY) {
  // SEAL_ONLY=1 → just the sealed-night leg (seconds; for iterating on the reader)
  selectedBy = 'SEAL_ONLY=1';
  await leg(LEGS[3], gateNightSeal);
} else if (process.env.MOBILE_ONLY) {
  // MOBILE_ONLY=1 → just the phone-width census (12 page loads; for iterating on the baseline)
  selectedBy = 'MOBILE_ONLY=1';
  await leg(LEGS[4], gateMobileViewport);
} else {
  await leg(LEGS[0], gateTestSuite);
  await leg(LEGS[1], gateProvenance);
  await leg(LEGS[2], gateNoNetwork);
  await leg(LEGS[3], gateNightSeal);
  await leg(LEGS[4], gateMobileViewport);
}
await browser.close();

const verdict = browserGatesVerdict(LEG_RESULTS, { selectedBy });
if (JSON_OUT) console.log(JSON.stringify(verdict));
else
  say(
    `  tepna.verdict/1: ${verdict.status}  ·  ${verdict.population.checked} checked / ${verdict.population.eligible} eligible / ${verdict.population.excluded} excluded${verdict.result && verdict.result.filtered ? '  ·  FILTERED (' + verdict.result.excludedBy + ') — not the gate' : ''}`
  );
/* THE EXIT CODE STAYS — CI reads it until the consumer reads the object (§3d). */
if (FAILS.length) {
  console.error('\n✕ BROWSER GATES FAILED:\n' + FAILS.map((f) => '  ' + f).join('\n'));
  process.exit(1);
}
say('\n✓ browser gates passed (render-coverage + provenance + no-network + night-seal + mobile-viewport)');
