<!--
  MUTATION-PIPELINE-INTEGRITY-2026-08-24-BRIEF.md — Tepna
  Copyright 2026 Michal Planicka
  SPDX-License-Identifier: Apache-2.0
-->
**Status:** IN-PROGRESS — **2026-12-26 (Plover): the zero-mutant-module guard is on main since #1726, and its box is ticked.** · **DRAIN 2026-09-19 (Kestrel): the box count below predates FIVE landings in this brief's own surface (`tools/mutation-ai-probe.mjs`, `tools/mutation-crawl.mjs`, `capture-host/tools/mutate_diff.py`, `capture-host/mmeta.py`) — ⚠️ this sentence said "its own `Affects:` surface" and **this brief has no `Affects:` field**, so it sent readers to a header line that does not exist; 65 of 514 briefs carry one and this is not among them, so do not size from it.** `b56e63a1` · `0fcb0fda` · `85fc7094` · `d2cb597d` · `89155a63` all touched `tools/mutate_diff.py` / `mmeta.py` after the 2026-09-11 count was taken, four of them on 09-18. ⚠️ I am recording the landings, NOT re-ticking boxes — that is the brief owner's call and needs their reading of what each PR actually covers. **The box most likely advanced is line 186, *"No diagnostic in this pipeline names a cause the code did not check"*:** `d2cb597d` and `89155a63` removed exactly such a diagnostic — `generated_count == 0` reported *"no mutable operator in this function"* when it meant *"this tool cannot examine this function"*, a wrong diagnosis of a right number, widened from `@property` to every decorator (50 of 1665 measured). That is ONE instance removed, not the universal the box asserts, which is why it stays unticked here. Line 114's zero-mutant-module guard may also have moved — `^def` anchoring was blinding `generated_count` to every class method (`0fcb0fda`), so a crash read as benign. Both want the owner's assessment, not mine. — 2026-09-11 (**UPDATE 2026-09-11 (Osprey): the scratch-verdict-cache box is OVERTAKEN by #2358 — see the `[~]` item. The staleness it guards was real and measured, but the fix is a sibling REFRESH on reuse, not a re-keyed cache: the mutants are a pure function of the mutated module, so folding a test or sibling revision into the key would discard a byte-identical 100 MB mutant file and the warm `.pyc`, i.e. the 22 min → 18 s reuse the cache exists for. Boxes now 1 ticked · 1 overtaken · 6 open. Recorded here because the 2026-09-02 drain line below says "1 of 8 … 7 open" and a reader would otherwise re-derive a box that a landing has already answered — the exact loss §📌 records seven times in one day.) · (originally 2026-08-28: **two of §6's five items shipped and were never stamped here** — their closure is recorded in a *sibling* brief. Audited item-by-item against the code and the on-disk corpus 2026-08-28; the three that remain now carry numbers instead of adjectives. See §6a.) · ⚠️ **API-LANE TRIAGE 2026-11-04 — RE-VERIFIED BY MAGPIE, NOT TAKEN ON ITS WORD.** The managed-agent lane read this brief at `4ca6b91cc` and reported seven acceptance items: two met, three open, one blocked, one superseded. I re-ran the cited check behind every MET item in my own tree and **every one reproduces** (one capture-host pytest selection, one git citation). An empty `-k` or `--group=` filter exits 0. So I read the collected count and the plan line, never the exit code, and none of them collected nothing. **The OPEN and BLOCKED verdicts stay the lane's self-report, unverified here.** The remainder the lane reports is five items, which its own batch file lists. · **Created:** 2026-08-24 · **Follows:** `MUTATION-SUITE-FOLLOWUPS-2026-08-17-BRIEF.md` (§3e) · **Affects:** `tools/mutation-ai-probe.mjs`, `tools/mutation-crawl.mjs`, `tools/mutate_diff.py`, `tools/ai-probe-overnight.sh` · **DRAIN 2026-09-02 (Osprey):** ~~verified 1 of 8 Done-when boxes ticked, 7 open — the least-advanced brief in this family.~~ (superseded 2026-09-11 — see the later clause) **Owner: Osprey. Next step:** re-scope before executing; 7 open boxes is more than one work-unit and the brief should be split or trimmed rather than picked up whole. · **TRIAGED 2026-09-25 (Osprey): park stands, but its VERIFICATION is stale against a moved surface — re-read before sizing.** This brief is execution-bound, not decision-bound, so landings on its own surface are decision-relevant, and the surface HAS moved since the last drain (measured 2026-09-25 against `origin/main`: 3 commits on `capture-host/tools/mutate_diff.py` since 2026-09-19 alone). Verified this pass: step-1 stale query non-zero from a 925-commit aged base with the positive control firing (RESIDUE 390 / capture.py 105 / CLAUDE.md 12); **0 of 56 pending changesets name it** while 11 name 7 other briefs, so the zero is real; Rule 0 run 2026-09-24. ⚠️ What I did NOT do, stated so nobody reads more into this stamp than it carries: I did not re-verify each Done-when item against the moved surface — that is the next pass's work, and it is now owed rather than optional. Status unchanged.

# The mutation pipeline reported converged for three days while discarding its own results

Five defects, found in one day, in a pipeline every gate said was healthy. They are recorded together
because **they chained**: each one hid the next, and the outermost produced a confident, specific, and
entirely fabricated diagnosis.

---

## 1 · The chain, outermost first

| # | defect | what it produced | fixed in |
|---|---|---|---|
| 1 | `CLI_FLAGS` missing 5 implemented flags | the drafting step refused all 8 files | #1704 |
| 2 | `\| tail -4` discarding the exit code, then the rejection reasons | the refusal exited 0 and read as green | #1704 / #1718 |
| 3 | draft step not gated on the probe's canary | drafted from data the probe had loudly refused | #1718 |
| 4 | `verdictFor` size guard ahead of the crash check | decisive crash-kills scored `kill:false` | #1720 |
| 5 | `journalVerdict` guard order | **1271 seed-pool kills per run journalled as `NOPROPOSAL`** | #1719 |
| 6 | crawl records omit `after` | the canary replayed `if (undefined)`, not the recorded op | #1723 |

🔴 **The reason this survived: every layer was individually plausible.** A refused file looked like a
stale crawl. A stale crawl looked like post-merge drift. Drift looked like a reason to re-crawl. Nobody
was wrong locally; the pipeline was wrong globally.

## 2 · The fabricated diagnosis — the most expensive single line

The probe printed:

> *"CANARY DID NOT FIRE — the source moved since the crawl, so recorded lines no longer address this code."*

**Three of the four accused files had ZERO commits since their crawl.** The real cause was defect 4
(their fixture functions return >100 KB, so every crash-kill hit the size guard), reached through
defect 6 (the replayed mutation was `undefined`-substitution, which crashes on declaration lines).

**A tool that reports a cause it did not measure is worse than one that reports nothing**, because the
next reader acts on it — here, by planning four re-crawls that were never needed.

- **Rule:** a diagnostic message may name only what the code actually checked. "Detection failed" is
  honest; "the source moved" is a hypothesis, and belongs in prose next to the evidence for it.

## 3 · Amnesia presenting as convergence

Defect 5 is the one that made everything look finished. `journalVerdict` tested `!lastN` before `hit`,
and a seed-pool kill sets `hit` while spending no tier — so the code journalled it as `NOPROPOSAL` and
discarded. **1271 per run.** Nothing new reached the journal, so:

- the distill output came out **byte-identical** to the previous day's apart from one date digit;
- the candidate count sat at exactly **1516** for three consecutive runs;
- and the run reported **"probe converged"**.

⚠️ **Converged and amnesiac are indistinguishable from the outside.** Both produce a stable number. The
discriminator is not the count — it is whether the count *should* have moved, which only a
liveness check can answer.

## 4 · Two dead branches, each naming the case it could never reach

Both defects 4 and 5 left a branch that existed **only** to handle the case its own guard order made
unreachable:

```js
record(key, 'KILL', { hit: rec, tier: poolHit ? 'pool' : tier });   // poolHit could never be true here
if (/^THREW/.test(mutStr) && /^THREW/.test(origStr)) …              // origStr-threw returned 2 lines up
```

**A dead branch that names a specific case is a bug carrying its own signature.** Both were found by
reading the code that *described* the absent behaviour, not by tracing the failure. Worth a sweep:
unreachable branches whose condition names a real scenario are a searchable class.

## 5 · What actually caught each one

Not one was caught by a gate. Every one was caught by the same move — **run it against the real failure
and check a number that should have moved**:

- 1271 pool kills reported vs **0** `FROM POOL` log lines.
- Byte-identical distill: `cmp` → differs at byte 46, the date.
- 32 canary refusals vs a **green** verdict line.
- 165 `KILLABLE` records vs **0** carrying `after`.
- Run 6 survived / run 7 killed with a **byte-identical tree**.

🔴 **The null experiment was the decisive one.** Every earlier attempt at §3e changed something, so
none could separate *"the change fixed it"* from *"a second run fixed it"*. Run 7 changed **nothing**
and settled it. **When two explanations both predict improvement, the experiment that improves nothing
is the one that discriminates.**

## 6 · Open

- [x] **Make `mutateAtLine` refuse an absent `after`.** Correct end state, deliberately deferred: every
      existing record lacks it, so refusing today stops the nightly pipeline. Reachable once crawls
      carry `after` (#1723).
      ✅ **DONE 2026-12-22 (Osprey).** Turnover re-measured first: 221 of 221 KILLABLE records in the
      30 crawl files on the rig carry `after`. `mutateAtLine` returns `null` for a non-string `after`;
      an empty string stays a legal deletion. The selftest legs failed first (4 named legs), then passed.
- [ ] **The MODIFY asymmetry** (`MUTATION-SUITE-FOLLOWUPS` §3e): tests are absent from
      `hash_by_function_name`, so a modified test should have been missed too — and was not. Measured,
      unexplained, and deliberately not guessed at.
- [~] ~~**Scratch verdict cache keyed on source + test revision**~~ — **OVERTAKEN 2026-09-11 by #2358,
      which fixes the DEFECT by a different mechanism and deliberately does not re-key.** The staleness
      this box guards is real and was measured: the key is the mutated module's sha alone, so a changed
      sibling (`tepna-report.sh`, a fixture, another module) did not move it and was not copied — three
      consecutive runs on `night_report.py` reported a baseline failure already fixed, byte-identical
      each time. #2358 refreshes EVERY sibling on reuse from the same `extras` list the initial copy
      builds, rather than adding the revision to the key.
      ⚠️ **Re-keying was the wrong fix and that is why it was not done**: the mutants are a pure
      function of the mutated module, so folding a test or sibling revision into the key throws away a
      byte-identical 100 MB mutant file and the warm `.pyc` with it — the 22 min → 18 s reuse this
      cache exists for. Refreshing the non-mutant content keeps both correctness and the reuse.
      The regression this box asks for EXISTS and asserts on a stale scratch directly rather than by
      running the gate twice (`tests/test_mutation_scratch_reuse.py`, plant-verified: reverting to the
      tests-only copy reds 2 of 4). Residual, recorded rather than hidden: a sibling DELETED from the
      tree still lingers in a reused scratch — copy-only, `--no-reuse` is the hatch.
- [x] **Zero-mutant-module guard** keyed on `exit_code_by_key` entries under the glob prefix. The
      `_ran` counter cannot express it: a crashed invocation increments it.
      **DONE, stamped 2026-12-26 (Plover, read against main).** §6a recorded it on 2026-08-28, and this
      box did not follow. `mutate_diff.py` calls `mmeta.tested_count`, which counts the decided
      `exit_code_by_key` entries under the glob. The guard came with #1726. A count of 0 with generated
      mutants goes to `_crashed`, and the run refuses. A meta that does not parse is "NOT MEASURED".
      `tests/test_mmeta.py` holds the count and passes. I induced no crash in a real mutation run. The
      two notes below are history: the search of 2026-09-19 did not follow the call through `mmeta.py`.
      ⚠️ **ASSESSED 2026-09-19 (Osprey) — STAYS UNTICKED. #2644's `^def` → `^\s*def` fix is ADJACENT,
      not this.** That fix repaired `generated_under_glob`, which counts mutants from the mutants
      SOURCE; this box asks for a guard keyed on `exit_code_by_key`, which records EXECUTION. Different
      quantities — which is the box's whole point, since it exists because a counter that can be
      incremented by a crash cannot express "zero mutants ran". `exit_code_by_key` currently has no
      consumer outside `capture-host/mmeta.py`, so no such guard exists. The fix was a necessary
      precondition (a generation count that was silently 0 for every class method could not have
      supported a three-way split) and it is not the guard.
      ✅ **AND THE BOX IS BUILDABLE TODAY — no new plumbing needed, which is the useful half.** Verified
      by a RECURSIVE search (my first pass used a non-recursive `capture-host/*.py` glob, which is the
      same narrow-pattern error as an anchored grep): the only references outside `mmeta.py` are a
      COMMENT at `mutation_diff.py:617` and `tests/test_mmeta.py`. That comment names the route —
      `mutmut results` walks `exit_code_by_key` itself, and the gate already parses its listing.
      ⚠️ **Build it from the listing with that comment's warning in hand, not around it:** it records
      that filtering the listing to `": survived"` produced TWO false verdicts, because
      `status_by_exit_code` also emits `timeout · suspicious · skipped · no tests · not checked ·
      caught by type check · check was interrupted`, and DEFAULTS to `suspicious` for any unseen exit
      code — so a mutant that timed out under load vanished and the gate reported every mutant killed
      about one no test ever saw. A zero-mutant guard that keys on status strings inherits exactly
      that. Key on ENTRY PRESENCE under the glob prefix, which is what the box already says.
- [x] **The crawler stores `before` as `.slice(0, 120)`** — this would corrupt a replay on a longer line. **0 of 165
      records reach the cap**, so it is theoretical; recorded so it is not rediscovered as a surprise.
      **DONE 2026-12-22 (Osprey).** `mutation-crawl.mjs` stores `before` and `after` up to the 50k bound of
      `input`, with a `beforeTruncated` / `afterTruncated` flag. `mutation-ai-probe.mjs` replays a record
      through `replayRecorded`, which refuses a flagged record. Three self-test legs pin it. One leg shows
      that the old cut replays the original line when the edit sits past character 120.

## 6a · AUDIT 2026-08-28 — item by item, against the code and the corpus

Run before proposing any work on this brief, per the house rule that a documented failure is not an
open failure. **Two of the five were already done.**

| § | item | verdict |
|---|---|---|
| 6.1 | `mutateAtLine` refuses an absent `after` | **OPEN — and correctly still deferred**, now with a number |
| 6.2 | the MODIFY asymmetry | **OPEN**, still unmeasured |
| 6.3 | scratch verdict cache, first-run control | ✅ **DONE — #1726** (`mmeta.py`) |
| 6.4 | zero-mutant-module guard | ✅ **DONE** — refuses on the induced failure |
| 6.5 | `before` stored `.slice(0, 120)` | **OPEN, still theoretical** — verified present |

### 🔴 6.3 and 6.4 shipped, and their closure is written in a DIFFERENT brief

`OXYII-G1-TRANSACTIONAL-SYNC-FOLLOWUPS-2026-08-23` records both — *"the mutation-cache re-key passed
its first-run control (#1726, `mmeta.py`), and the zero-mutant-module guard refuses on the induced
failure"* — while this brief has carried them as open for four days. Nobody was wrong locally: the
work was done, and the team stamped it where they executed it rather than where they proposed it.

That is the third instance of this shape in one week, and the correction is the standing one:
**stamp the closure at the narrative, not only at the changelog** — and when a sibling brief executes
your item, you owe the stamp in BOTH places.

⚠️ **6.4 shipped by a DIFFERENT mechanism than proposed, and that is worth recording rather than
smoothing over.** This brief specified *"keyed on `exit_code_by_key` entries under the glob prefix"*;
`mutate_diff.py` instead keys on `mmeta.generated_count(work, module, g) == 0` and a separate
`_crashed` list, and hands `_ran` back in both cases (`_ran -= 1`). The brief's stated objection to
the alternative — *"the `_ran` counter cannot express it: a crashed invocation increments it"* — is
answered by decrementing it rather than by re-keying. The change satisfies the concern; the proposed
implementation is not the one that landed. A reader comparing the two would otherwise conclude the
item was still open.

**Correction 2026-12-26 (Plover):** on main the guard is keyed as this brief proposed.
`mmeta.tested_count` reads `exit_code_by_key` under the glob, and the count of generated mutants only
separates a crash from a function with nothing to mutate. Row 6.5 of the table is also closed, on
2026-12-22, in §6.

### 6.1 — deferred is still right, and the deferral now has a completion percentage

The brief defers this because *"every existing record lacks it, so refusing today stops the nightly
pipeline"*, reachable *"once crawls carry `after` (#1723)"*. Measured across every
`.mutation-crawl/*.crawl.json` on this box, 2026-08-28:

> **181 of 2703 mutant records carry `after` — 6.7 %.**

#1723 landed and the writer is correct (`mutation-crawl.mjs` `probeFile` records `after` beside `before`), but
**the corpus has not turned over**. Refusing today would still stop the pipeline on 93 % of records.
So the deferral stands — and *"deferred until crawls carry `after`"* is now *"deferred, 6.7 % of the
way there"*, which is a condition the next reader can re-measure in one command instead of re-deriving.

`mutateAtLine` currently guards `before` only (`if (!b) return null`) and takes `after` unguarded —
verified at `tools/mutation-ai-probe.mjs:424`.

### 6.5 — verified present, still theoretical

`mutation-crawl.mjs` `probeFile` still stores `before: String(m.before).trim().slice(0, 120)`. Unchanged, and
unchanged in consequence: recorded so it is not rediscovered as a surprise.

### What this audit did NOT do

It did not touch 6.2. The MODIFY asymmetry is *"measured, unexplained, and deliberately not guessed
at"*, and an audit that has not run the measurement has nothing to add to that — saying so is the
honest outcome, not a gap in the audit.

## 7 · Done when

- [x] **Audited 2026-08-28 (§6a)** — 6.3 and 6.4 were already built (#1726 / induced-failure refusal);
      6.1 and 6.5 are recorded as deferred **with measurements** (6.7 % corpus turnover; the slice
      verified present); 6.2 remains open and unmeasured, stated rather than guessed.
- [x] 6.1 built with a control that fails first, once corpus turnover makes refusal safe (re-measure
      the 6.7 % before starting).
      ✅ DONE 2026-12-22 (Osprey): 6.7 % re-measured as 221 of 221; the control failed first.
- [ ] No diagnostic in this pipeline names a cause the code did not check.
      ⚠️ **ASSESSED 2026-09-19 (Osprey) — STAYS UNTICKED, and now with a named counter-example rather
      than an absence of evidence.** #2632/#2651 removed ONE such diagnostic (the `timeout_multiplier`
      advice), which is an instance and not the universal this box asserts. Enumerating the pipeline's
      advisory strings finds a survivor: `capture-host/tools/mutate_diff.py` `main` prints *"no generated
      mutant matches … — the line moved, or the entry is malformed"*, naming **two** causes and
      checking **neither**. The box cannot tick while that stands, and the tick — when it comes — needs
      an enumeration, not another single removal.
