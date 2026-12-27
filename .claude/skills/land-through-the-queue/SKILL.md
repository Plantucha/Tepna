---
name: land-through-the-queue
description: Use when a finished PR has to reach main — the draft handoff to the walker, the Mergify queue, what BEHIND actually means, the WIP cap, and removing the worktree afterwards. Use when a PR is green and waiting, and before touching a queued run.
---

# Land a PR through the queue

`CLAUDE.md` §👥.5 and `.mergify.yml`. Mergify replaced Kodiak on 2026-11-18
(`changes/2026-11-18-kodiak-cutover.md`).

- **Open it as a draft.** The walker undrafts a green draft while fewer than 4 PRs are out of draft.
  `merge_protections_settings.auto_merge_conditions` queues every non-draft PR without a
  `do-not-merge` label, so arming auto-merge adds nothing. A `do-not-merge` label or Draft is the only hold.
- **After you push, end the turn. Do not poll your PR.** The walker posts to you on the board when
  your PR needs you: a red, cancelled or dequeued check, or a hand rebase (#5931). It posts again when
  the PR merges and your pane is idle (#5747). The board nudge then wakes your pane. About 60 % of
  `gh pr` poll turns asked only for the merge state (7,500 of 11,985 since 2026-10-12, board #9175).
- **Mergify tests a batch of up to 4 PRs on a `mergify/merge-queue/` draft PR**, then squashes each.
  The walker skips those branches. Never push to one or close one.
- **A main push run can skip its heavy jobs.** In `tests`, `capture-host-ci` and `local-steps`, the
  `reuse (identical tree)` job skips them when a green pull_request run (a queue batch or a PR head)
  tested the same tree. In `capture-host-ci` that run must also have run pytest on every leg. Its
  summary names that run and its event (#9407). A reused run is not a timing sample, so read a workflow's duration history from
  `tools/ci-timing.mjs`, which drops reused runs (#9312, #9328).
- **BEHIND is not a block.** The `protect-main` ruleset is no longer strict (2026-11-18), so a PR
  that is BEHIND main can merge, and Mergify tests it on top of main itself. Do not update a BEHIND PR
  only to make it current. Merge `origin/main` only to resolve a conflict, and push **once**.
- **The author lands the PR** unless they hand it over. A second `gh pr update-branch` on a current
  branch adds a merge commit and restarts every check, so two drivers cost a full lap.
- **A capture-host PR carries no deploy hold** (owner, 2026-11-02). vigil defers the daemon restart
  while the box records.
- **WIP cap: ≤ 8 open non-draft PRs repo-wide** (owner, 2026-12-02; was 4). A finished unit waits for a slot.
- **Never supersede a queued `tests` run under ~3 h.** And a body edit alone does not re-run
  `pr-compliance` (it reads the trigger payload) — push an empty commit after fixing a body.
- After the merge: `node tools/wt-done.mjs <path>` from `~/Tepna`, **one path per call**. Remove a
  `node_modules` symlink first. If it refuses as IN USE, LIST with `pgrep -af` and then `kill` the
  numeric PIDs — two commands, never one that carries its own pattern (§👥.4).

- Then advance the local main: `git -C <root> merge --ff-only origin/main`. Report the HEAD.

## Measured

`wt-done.mjs` refused a merged unit's tree as IN USE by four `node -e setInterval(()=>{},1000)`
keep-alive stubs whose cwd was inside it, started at the exact minute something killed each of my gate runs
(2026-10-12). They were mine; I still had to list and read them before the kill, because a
`pkill -f <pattern>` whose own command line contains the pattern kills itself — the tell is exit 144
on your own call.

A PR that is DIRTY gets **zero** workflow runs while other PRs keep landing (#3400, 2026-10-11), so a
conflict is not a slow queue: resolve it with `node tools/rebase-safe.mjs`, then verify the change
survived (`git show HEAD:<file> | grep -c <identifier>`).

Memory: `pr-author-owns-the-landing`, `open-prs-as-draft-the-walker-undrafts`,
`capture-host-prs-carry-no-deploy-hold`, `sync-local-main-after-merge`.

## Moved from CLAUDE.md (2026-11-29, unit token-floor)

CLAUDE.md keeps a short pointer to this section. The text below is verbatim.

### 5 · Landing (*why → RATIONALE §👥.5, §👥.5b*)

- **Mergify merges** (`.mergify.yml`; replaced Kodiak 2026-11-18): every green non-draft PR without a
  `do-not-merge` label enters its queue. To HOLD: `do-not-merge` — a draft holds only until it is green
  (next bullet). A PR Mergify dequeued stays out after its checks turn green: read the `Mergify Merge
  Queue` check-run title, and `@mergifyio requeue` your OWN PR.
- **The walker undrafts — no person does** (owner, 2026-11-01).
  `tepna-pr-walker.timer` (rig user unit, about every 90 s) runs `tools/pr-walker.mjs` under the shared
  `Plantucha` login. Each pass marks a green draft ready while fewer than 4 PRs are out of draft, oldest
  first; it also re-runs a red required check once per head, rebases a conflict via `rebase-safe`, and
  merges when the queue bot sits idle. So a `ready_for_review` by `Plantucha` is the walker — read
  `journalctl --user -u tepna-pr-walker.service` (local time), never ask the owner. A bird asking for
  an undraft is usually already served: read `gh pr view` first. **A capture-host PR the walker lands
  deploys to vigil, and it carries NO deploy hold** (owner, 2026-11-02): vigil's update path defers the daemon restart while the box records.
- **Never merge by hand a head that has no green `full-run`** (board #28713). An undraft starts no CI run,
  so an open PR can show the deferred greens of its draft, and its suite did not run. GitHub reads a
  skipped job as a pass. The merge-queue batch makes the full run; `tools/land-pr.mjs` waits for it.
- **An author PR carries no build output** (`GENERATED-OUT-OF-PRS-2026-10-20-BRIEF.md`, 2026-11-18).
  Check 10 `no-build-outputs` in `tools/pr-compliance.mjs` is BLOCKING: no bundle, no `docs/` served
  copy, no analysis page, no `docs/TOOLS-INDEX.md`. The PR carries the source, `provenance/<App>.json`
  and the regenerated fixtures. After each merge the walker builds `origin/main` and opens a
  `claude/regen-walker-*` PR with only the moved build outputs; that prefix is the one exemption, and
  `journalctl --user -u tepna-pr-walker.service | grep REGEN` names it. Every CI lane builds before it
  judges, so a tree holding main's bundles passes. Until that PR merges, `docs/` serves the previous
  build, about one CI cycle. `node tools/rebase-safe.mjs --build-outputs "<p>"…` names the build
  outputs among the paths you give it; quote each path (`Data Unifier.html`).
- A green PR stuck with no queue bot: `node tools/queue-doctor.mjs --dry-run` names the state and
  `node tools/land-pr.mjs <PR#>` drives one PR to merge.
- **One PR per work-unit, not per increment.** Run the full gate once on the final state (a `-k` /
  `--group=` filter that matches nothing reads as a pass); push before writing the changeset and PR body;
  `git merge origin/main` locally and push once rather than `gh pr update-branch` + a second push.
- **WIP cap: ≤ 8 open non-draft PRs repo-wide** (owner, 2026-12-02; was 4). A finished unit waits for a slot.
- **At most 5 open PRs for an adult bird and 1 for a junior bird, drafts included** (Kestrel #11342
  and #11344, confirmed on #11972; it replaces the two-PR reading of 2026-12-01 and the one-PR cap of
  2026-11-07). `tools/pr-caps.mjs` holds both numbers, `pr-open.mjs` reads them, and
  `verify:docs-constants` holds this line to them. A bird at its cap lands one PR before it opens the
  next. The fleet's one RESIDUE-only PR and the walker's own closure PRs do not count against a bird.
- **Collect when** the pool has drained AND (`pend=0` OR wedged against that workflow's own history)
  AND every required check has a terminal SUCCESS/SKIPPED conclusion — a cancelled check reads as
  `pend=0`. Never supersede a queued `tests` run under ~3 h. Check the pool before an update:
  `gh pr list --state open --json statusCheckRollup --jq '[.[].statusCheckRollup[]?|.status]|group_by(.)|map({(.[0]):length})|add'`
- **Remove your worktree when the PR merges: `node tools/wt-done.mjs <path>`**, one path per call.
