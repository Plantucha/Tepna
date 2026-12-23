<!-- SPDX-License-Identifier: Apache-2.0 · Copyright 2026 Michal Planicka -->
**Status:** IN-PROGRESS (2026-12-22: the queue and every stage of §5 are live. One acceptance item is still open. The provenance fragment conflicted in the measurement of §6.2. Steps 1 to 4 of §6.4 landed after it, in #8445 and #8455. On 2026-12-23, one pair after them still conflicts (§6.2). Both PRs still carried the identity values. Step 5 of §6.4 is open.) · **Created:** 2026-10-20

# GENERATED-OUT-OF-PRS — take the generated trees out of the PR diff, then batch the queue

> Owner, 2026-10-20: adopt a batching merge queue, and keep generated bundles out of PR conflicts.
> This brief measures the cost and states the sequence. The two changes depend on each other.
> A batch of PRs that each re-bundle one orchestrator conflicts inside the batch branch.
> So the generated trees leave the PR first, and the queue batches second.

## 1 · What the churn costs today

| measurement | value | window |
|---|---|---|
| first-parent commits on `main` that touch a root bundle | 64 of 400 | the last 400, as of 2026-10-20 |
| bundles inside GATE A | 9 | `manifest-gate.js MANIFEST_BUNDLES` |
| orchestrators re-bundled by any inlined change | 2 | `build.mjs ORCHESTRATORS` |

Prior work names the mechanism:

- `CLAUDE.md` §2c: the two orchestrators collide across PRs that share no source.
- Memory `same-node-units-collide-in-generated` (2026-09-23): two units in one node collide on every merge. The collisions sit in the bundle, `docs/<Node>.html`, the provenance fragment and the goldens. The sources merge clean.
- Board #621 and #622 (2026-10-20): GitHub creates no workflow run for a PR it holds CONFLICTING. An empty commit does not help. Only a push that carries a merge of `origin/main` starts the checks.

A generated conflict therefore costs a session turn, a rebuild and a full CI cycle. The diff does not change.

## 2 · The proposal

PRs carry source only. A job on `main` rebuilds the generated trees after each merge and commits them.

1. A PR changes `*.js`, `*.src.html`, tests, tools and docs.
2. CI on the PR runs `build.mjs --check` against a fresh build, not against committed bundles. The gates run on the fresh build.
3. After a merge, a workflow on `push` to `main` runs `build.mjs --all`, `build-docs.mjs` and the regen tools. It commits the generated trees as one bot commit.
4. `tools/rebase-safe.mjs` keeps its generated list. It has less to resolve.

### 2.1 · What has to change

| part | today | after |
|---|---|---|
| GATE A (`manifestHash`) | a PR commits the ledger beside the bundle | the post-merge commit writes the ledger |
| GATE B (fixture outputs) | a PR regenerates moved goldens | unchanged: goldens are inputs to a test, so they stay source |
| `docs/` served copies | a PR rebuilds them | the post-merge commit rebuilds them |
| `release-ledger` check 7 | reads code moved since the last snapshot | unchanged |
| `commit-shape.mjs` | knows `Revert ` and `rescue:` | also exempts the bot commit, by its declared author |

### 2.2 · Open questions for the owner

1. **ANSWERED 2026-11-12 in §2.2.1.** Does anything read a bundle from a PR branch? Nothing downloads one. Three tools read the committed bytes on every pull request.
2. **ANSWERED 2026-10-20 (board #666).** May a bot commit to `main`? The owner ruled that PRs stop carrying the generated bundles and a post-merge bot commit writes them. §5.1 states how the bot reaches `main` without a ruleset change.
3. **ANSWERED 2026-10-20 (board #667).** Should the bundles move to release time only? No. The bot rebuilds the generated trees after every merge to `main`.

### 2.2.1 · Who reads a committed bundle on a pull request (measured 2026-11-12)

Question 1 asks whether anything reads a bundle from a PR branch. Nothing downloads one.
Three tools read the committed bytes, and each one runs on every pull request. The browser
lane is the hardest case. It serves the checkout over HTTP and opens the built pages in a
real browser.

| consumer | what it reads | where it runs |
|---|---|---|
| `verify-provenance.html` | `fetch`es each of the 9 `MANIFEST_BUNDLES` and hashes the bytes | `tests/browser-gates.mjs:515` |
| the mobile-viewport leg | opens 12 built pages at 375 px | `tests/browser-gates.mjs:785` |
| the night-seal leg | opens `OverDex.html` | `tests/browser-gates.mjs:634` |
| `Dex-Test-Suite.html?full` | loads every bundle's modules | `tests/browser-gates.mjs:326` |
| `tools/build.mjs --check` | holds the 11 owned bundles against a fresh build | `tests.yml:166` |
| `tools/module-carriers.mjs` | reads every root `*.html` from disk | `local-steps.yml`, `npm run verify:module-carriers` |

The browser lane runs twice on a pull request. `browser-gates.yml:174` runs `npm run gates:browser`.
`no-network.yml:100` runs the same script. Both start a server on the checkout first.

**Two negative answers.** No workflow uploads a bundle as an artifact. `mutation.yml:143` uploads
`mutation-diff.ndjson` and `mutation-diff.log`, and nothing else. No tracked file holds a
branch-pinned download link to a bundle. The one `/blob/` hit names an external SDK document.

```sh
grep -rn 'upload-artifact' .github/workflows/
grep -rnE 'raw\.githubusercontent|/blob/|/raw/' --include='*.md' --include='*.yml' .
grep -nE 'page.goto|MOBILE_PAGES|LEGS =' tests/browser-gates.mjs
grep -n 'MANIFEST_BUNDLES' verify-provenance.html
grep -nE 'readFileSync|readdirSync' tools/module-carriers.mjs
```

**What this costs the proposal.** A pull request that carries no bundle gives the browser lane no
page to open. So §2 owes one build step before each server starts. `build.mjs --all` writes the
11 bundles. The lane then judges a fresh build rather than the committed one.

GATE A keeps its
meaning, because a fresh bundle carries the fresh `manifestHash`. Section 2 already proposes that
change for `build.mjs --check`, so one step serves both.

## 3 · The batching queue

The repo is user-owned, so the native merge queue is not available (`CLAUDE.md` §5). Two routes exist:

- Install the Mergify app on this repo. It batches PRs on a personal repo.
- Move the repo into a GitHub organisation. The native queue then works, and every workflow already listens on `merge_group`.

Both routes need an owner action: an app grant or a transfer.

### 3.1 · The Mergify configuration (committed 2026-11-18)

`.mergify.yml` is on main and stays inert until the owner installs the app. The file's header states
each choice. The two changes from the October draft follow:

- The squash message keeps the title, the number and the PR body, so each commit on main still
  carries the `Fleet-Session:` trailer, as under Kodiak.
- The file holds no `merge_conditions` list. Mergify reads the required checks from the
  `protect-main` ruleset, so the two lists cannot drift.

The same PR closes the two defects that would stop the first batch:

| defect | effect without the fix | fix |
|---|---|---|
| `pr-compliance.mjs` runs inside the required `test` job, and a batch PR carries no `Rule 0:` line and no trailer | every batch reds, and the queue merges nothing | `queueBatch()` exempts the `mergify[bot]` author on a `mergify/merge-queue/` branch |
| the walker undrafts every green draft, and Mergify tests a batch on a draft PR | the walker readies the batch PR and takes it from the queue | `plan()` drops a `QUEUE_BRANCH_PREFIX` branch before it counts the pool |
| the walker merges a green PR after Kodiak stays quiet for 20 min | without Kodiak, the walker merges one PR around every batch | the fallback runs only while `.kodiak.toml` is on main |

Two facts stay unmeasured until the app runs: the author login of a batch PR and the event that
starts CI on it. The exemption keys on Mergify's documented defaults.

### 3.2 · Cutover

1. Land §2 first. Done: every stage of §5 is built.
2. Land `.mergify.yml` and the three fixes above. This step needs no owner action, because the file
   stays inert.
3. The owner removes `.kodiak.toml` from main, or uninstalls the Kodiak app. From the next pass on, the
   walker plans no fallback merge.
4. The owner installs the Mergify app on this repository.
5. Watch one full batch land. Then retire `tools/queue-doctor.mjs` and `tools/land-pr.mjs`, or keep
   them for the fallback.

## 4 · Acceptance

- [x] A PR that changes one `*-dsp.js` carries no generated path in its diff.
- [ ] Two PRs that change one node merge in sequence with no conflict and no extra push. Measured on
      2026-12-22 and not met: the provenance fragment conflicts (§6.2). That measurement is older than the
      repair of §6.4 (#8445 and #8455). One pair after the repair, on 2026-12-23, is not met either (§6.2).
- [x] GATE A and GATE B pass on `main` after the bot commit.
- [x] The queue lands a batch of two or more PRs in one CI cycle (§6.1).
- [x] `CLAUDE.md` §2c and §5 describe the new path. The owner edits `CLAUDE.md`.

## 5 · Execution plan (Kestrel, 2026-11-18)

### 5.0 · The cost has doubled

| measurement | value | window |
|---|---|---|
| first-parent commits on `main` that touch a root bundle | 123 of 400 | 2026-11-11 to 2026-11-18 |
| the same count when this brief was written | 64 of 400 | the 400 before 2026-10-20 |

The command counts a commit when its diff names one of the 12 owned bundles at the root:

```sh
git log --first-parent -400 --format=%h origin/main | while read c; do
  git diff-tree --no-commit-id --name-only -r "$c" | grep -qE '^(OxyDex|HRVDex|PulseDex|GlucoDex|ECGDex|CPAPDex|MotionDex|PpgDex|EEGDex|Integrator|OverDex|Data Unifier)\.html$' && echo "$c"
done | wc -l
```

### 5.1 · How the bot reaches `main`

The `protect-main` ruleset (id 18794443) holds four rules: `deletion`, `non_fast_forward`,
`required_status_checks` and `pull_request`. Its one bypass actor is a repository role in
`pull_request` mode. So no actor can push a commit to `main` directly, and a bot is no exception.

Decision (CLAUDE.md §7, board entry beside this PR): the bot opens a PR, and it does not push.
`tools/pr-walker.mjs` already opens the RESIDUE-only closure PR from its own checkout
(`closureCommitMessage`, `gh pr create --draft`). A regeneration pass reuses that path. It keeps one
regeneration PR in flight, and Kodiak lands it like any other PR.

Rejected: a ruleset bypass for a bot. It changes branch protection, which only the owner may do, and
it gives a token the right to write `main` without checks. The owner can still choose it, and stage 3
then becomes a direct commit.

### 5.2 · `provenance/` stays in the PR

`provenance/<App>.json` holds two kinds of field:

- `manifestHash` and `computeHash`, which `build.mjs` derives from source.
- `verifiedUnder`, which only `tools/verify-fixtures.mjs` writes, after a green run over the real corpus.

CI holds no corpus, so a bot cannot write `verifiedUnder`. The author's PR keeps carrying the
fragment, as it does today. A fragment is per app, so two PRs collide on it only when they change
one node. The bundles, the `docs/` copies, the analysis tools and `docs/TOOLS-INDEX.md` leave the PR.

### 5.3 · Stages

Each stage is one PR, and each lands before the next starts.

1. **CI builds before it judges.** `tests.yml`, `browser-gates.yml`, `no-network.yml` and
   `local-steps.yml` run `node tools/build.mjs --all`, `build-docs.mjs` and `build-analysis.mjs`
   before any step that reads a built page. Every gate then judges a fresh build. This stage
   changes no behaviour while PRs still carry the bundles, because a fresh build equals a current
   committed one. It is safe to land alone.
2. **The check that a PR carries no generated path.** A new `pr-compliance.mjs` check names any
   generated path in a PR diff. The list comes from `rebase-safe.mjs`'s own builder-declared set,
   minus `provenance/**`. It starts advisory. The walker's regeneration PR is exempt by its
   declared author, as `commit-shape.mjs` already exempts `Revert ` and `rescue:`.
3. **The regeneration pass.** `pr-walker.mjs` gains a pass. After a merge it builds `origin/main`
   in its checkout. When a generated path differs, it opens one draft PR with only those paths.
   `commit-shape.mjs` learns the same exemption.
4. **Flip stage 2 to blocking.** Then authors stop staging bundles, and `rebase-safe.mjs` has only
   provenance fragments and `tests/dex-tests.js` left to resolve.
5. **The owner edits `CLAUDE.md`** §2c, §5 and the re-bundle checklist (acceptance item 5).

### 5.4 · What a session still runs locally

An author still runs `build.mjs --all`, because `verify-fixtures.mjs`, the browser lane and
`Dex-Test-Suite.html?full` read built pages. The bundles then show as modified in the author's
worktree. The author leaves them unstaged, and `wt-done.mjs` already discards a merged worktree.

### 5.5 · Open risk

The served site reads `docs/` on `main`. Between a merge and its regeneration PR, the site serves the
previous build. Kodiak's serial queue sets that lag at one CI cycle per regeneration PR.

## 6 · Acceptance items 2 and 4, measured (2026-12-22)

Window: 2026-11-19 00:21Z, the first Mergify batch, to 2026-12-22 11:35Z. The source is the GitHub record of
each PR and the commits on `main`.

### 6.1 · Item 4 is met: the queue lands batches

Mergify tests each batch on one draft PR, and it names the merged PRs in the title of that draft.

| PRs in the merged batch | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 |
|---|---|---|---|---|---|---|---|---|
| batches | 548 | 354 | 108 | 18 | 5 | 3 | 3 | 2 |

- 493 of the 1041 merged batches held two or more PRs. They landed 1184 PRs.
- Each of the 493 draft heads has at most one run of each workflow, and no force-push moved a head. So one CI cycle
  tested the whole batch.
- The PRs of one batch merged within 27 s of each other. The median is 5 s. A title names at most five PRs,
  so this row does not cover the other PRs of the eight larger batches.
- A batch of two or more took 10.6 minutes from open to close (median).
- The other 80 drafts closed or stay open with no merge in the title. This measure leaves them out.

Each PR also runs its own checks before it enters the queue. The batch saves the second cycle, not the first.

### 6.2 · Item 2 is not met: the provenance fragment conflicts

**2026-12-23:** this measurement landed in #8424, before #8445 and #8455 built steps 1 to 4 of §6.4.

**One pair after the repair (Plover, 2026-12-23).** #8573 merged as `bef66c930` while #8554 was open at
`a4c874f9f`. Both branches start from `72c7a4c5d`, which holds #8455. The replay with `git merge-tree` gives:

- Eight files conflict: `provenance/PpgDex.json` and seven PpgDex fixtures. No source, test or brief conflicts.
- In the seven fixtures, each line in conflict is a `manifestHash` or a `computeHash` of the `code` block. In the
  fragment, the values that differ are `manifestHash` and `verifiedUnder`.
- So no known answer conflicts. The two PRs still carried the identity values that §6.4 lets a PR leave out.

This is one pair, and not a rate. It shows that steps 1 to 4 permit the repair and do not cause it. Step 5 asks
each author for it, and `verifiedUnder` still needs the answer of §6.4.

The measurement before the repair:

A pair is two PRs that changed a source of the same node and merged one after the other. Both were open when
the first one merged. A replay then merged the head of the second PR, as it was at that moment, into `main`
with `git merge-tree`.

| the two PRs | pairs | conflict in the replay | a rebase push before the merge |
|---|---|---|---|
| both change one `provenance/<App>.json` | 101 | 100 | 100 |
| no fragment in common | 14 | 3 | 3 |
| total | 115 | 103 | 103 |

- **The fragment is in each of the 103 conflicts,** and the line that conflicts holds `manifestHash`. In the
  three pairs with no fragment in common, an earlier merge had changed the fragment.
- **In 55 of the 103 the fragment is the only file in conflict.** In 38 more, the other files are goldens and
  exports of the regeneration tools. Ten conflicts touch a source, a test or a brief.
- **In 84 of the 103 the first PR of the pair caused the conflict.** In 19 the second PR was already in
  conflict with `main`.
- Seven pairs merged with no conflict and no push. In each one, the two PRs share no fragment.
- No conflict names a built page. So stage 4 of §5.3 did its part, and the fragment is what stays.

Each rebase push starts a new CI cycle for the second PR. The 103 pairs hold 81 different second PRs.

### 6.3 · What is left

An author cannot avoid this conflict. `manifestHash` is a hash over the whole bundle, so two changes to one
node always give two different values for one line.

**Proposal, for the coordinator to decide:** the regeneration PR of the walker also writes `manifestHash`,
`computeHash` and the goldens that hold them, as it writes the built pages today. The author's PR then
carries the source only. `verifiedUnder` needs a separate answer, because `tools/verify-fixtures.mjs` writes
it after a run on the real corpus, and CI has no corpus. The walker runs on the rig, which has it.

The coordinator accepted this proposal on 2026-12-22 as a plan only (board entry #18610). §6.4 is that plan.

### 6.4 · The plan (steps 1 to 4 are built, 2026-12-22)

**The rule: the PR keeps the answers, and the walker writes the identity.** A fragment holds two kinds of value.

| kind | values | who writes it after this plan |
|---|---|---|
| identity of the code | the bundle's `manifestHash`, the `manifestHash` of each fixture record, the `code` block inside a fixture file | the walker's regeneration PR |
| known answer | the fixture file without its `code` block, `inputHashes`, a new fixture | the author's PR |
| proof of a run | `verifiedUnder` | the walker, from `tools/verify-fixtures.mjs` only |

The author keeps the answers, because only the author can say why an answer moved. A walker that wrote a moved
answer would hide a regression.

**What changes, in order**

1. ✅ **`outputHash` leaves the code identity out** (`ManifestGate.fixtureSha16`). The fixture files of ECGDex, OxyDex and PpgDex hold
   `code.manifestHash`, so their `outputHash` moves with each build. The hash must read the fixture with its
   `code` block masked. This step regenerates each fragment once and changes no rule.
2. ✅ **Gate A gets two readings** (`leaveIdentity`). On a PR, it builds the head and reports which bundles have a new
   `manifestHash`. The fragment on that head must equal the one on the base for each identity value. On the
   regeneration PR and on `main`, it compares the bundle with the ledger, as it does today.
3. ✅ **Gate B on a PR compares answers** (the suite did this already). It runs each node that the PR changed, masks the `code` block and compares
   with the fixture. A moved answer without a regenerated fixture stays red.
4. ✅ **The regeneration pass writes the identity** (`buildAndPlan` and `identityOnly`). `REGEN_STEPS` in `tools/pr-walker.mjs` already runs
   `build.mjs --all`, which writes the fragments. The pass then also runs the regenerator of each node that moved.
   It refuses when a masked fixture differs, and it names the file. That difference belongs to an author.
5. **Check 10 of `pr-compliance.mjs` gets the identity values,** first as advice and later as a block.

**How steps 2 and 3 are built.** The build-first step of CI holds the rule, so the later gates stay as they are.

- The step builds the change. It reads each fragment at the head, at the base and after the build.
- It passes when the build moved the identity only, and the change wrote no identity of its own.
- It then writes the built identity into the fragments of its own checkout. Gates A and B read those.
- A wrong hash that the change wrote stays red. A right hash passes, so the old way still works.
- `main` uses the same rule, with its parent commit as the base. So it stays green until the regeneration PR.
- `tests/run-tests.mjs` loads each of the 32 fixtures with a committed input, and the suite runs its node again.

**One part is stricter than the plan.** CI cannot run a fixture whose recording is not in the repository. Such a
fixture must hold a `verifiedUnder` that equals the `computeHash` of the build. So a change to a computation still
needs a run on the corpus before its PR passes.

The plan gave that run to the walker, after the merge. A forgotten answer then stops each regeneration of `main`
until an author repairs it. The cost is some of the 88 conflicts of the replay below: two PRs
that both move `verifiedUnder` of one node still conflict.

**The answer for `verifiedUnder`.** It says that a run on the real corpus gave the fixture again under one
`computeHash`. So it cannot come from a build, and it cannot come from CI.

- The walker runs on the rig, which has the corpus. It runs `verify-fixtures.mjs` after the rebuild, and that
  tool stays the only writer.
- When the tool refuses or fails, the regeneration PR carries the old value. The fixture then reads UNVERIFIED,
  and `release.mjs` refuses a release, as it does today.
- The regeneration PR never waits for this run. The proof can follow in the next one.
- The author still runs `verify-fixtures.mjs` before a DSP change and names the result in the PR body.

**What it can remove.** At most 93 of the 103 conflicts hold generated files only. The count is lower when both
PRs of a pair move the same fixture answer, because that conflict is real. The plan does not touch the other ten.

**What gets worse**

- Between a merge and its regeneration PR, the ledger on `main` names the previous bundle. The built page is also
  the previous one, so gate A stays true on `main`.
- A PR no longer shows its new `manifestHash` in the diff. The report of step 2 replaces that.
- `verify-fixtures.mjs` can run the full suite, about 8 minutes, inside a pass with a limit of 20 minutes. So the
  run needs its own unit, or one node for each pass.

**The replay, run on 2026-12-22.** It takes the same 115 pairs. It removes the identity values from the merge
base, from `main` and from the head of the second PR, and then it merges with `git merge-tree`.

| what is out of both sides | pairs that conflict |
|---|---|
| nothing (as today) | 103 |
| each `manifestHash` and `computeHash` in the fragments | 71 |
| the same, and `verifiedUnder` | 52 |
| the same, and the `code` block of each fixture, with `outputHash` over the masked fixture (steps 1 to 5) | 15 |
| the same, and `outputHash` itself | 10 |

- **The plan removes 88 of the 103 conflicts.** No pair that merged before the change conflicts after it.
- Five of the 15 conflict on `outputHash` alone. Both PRs moved an answer, and the fixture text merged with no
  conflict. The three of the five that the replay read closer add different fields.
- `outputHash` is a hash of a file that is in the tree, so a tool can compute it. If the walker writes it too, ten stay.
- The ten hold a source, a test, a brief or a ledger outside `provenance/`. Three of them hit
  `analysis/treatment-response-yield-pin.json`, and in one of those it is the only file.
- **A clean merge is not a correct answer.** Two PRs that move one computation can merge as text and give an answer
  that neither one tested. Step 3 finds that on the queue's draft, because it runs the node again. It cannot find it for a
  fixture whose input is outside the repository.

**To do before a flip.** Steps 1 and 4 can land first, because an author's PR that still carries the identity
stays correct.
