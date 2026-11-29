---
name: kill-a-mutant
description: Use when the CI context "mutation (diff-scoped)" reports a survivor, when a mutation run reports REFUTED or UNDECIDED, or before writing or dropping an entry in an equivalence ledger — who proposes the distinguishing input, who writes the test, the hand plant that proves it, and the modules no local run may touch. Use before launching any local mutate_diff.
---

# Killing a mutation survivor

CI judges: the context `mutation (diff-scoped)` runs on every push, and the `mutation` workflow does the same for JS. Run `capture-host/check.sh` before a
push; run no local `mutate_diff` as a pre-push gate.

## The sequence

1. Read the survivor from the CI job, with its key and its function. `node tools/mutation-survivors.mjs list --open`
   lists the survivors that outlived their PR.
2. Export the source: `node tools/codex-export.mjs` prints the directory. **Source may go to an external
   model; the corpus may not.** The tool omits the data trees and the captured fixtures, and it refuses
   when one stays. Never hand-build an export.
3. Ask the API coder for ONE distinguishing input, or an equivalence argument that cites lines. Ask for
   no test code. Use `qwen-board` first. `mistral-board` is the fallback when qwen fails or a crawl holds the GPU.
   A `codex exec` call needs `--sandbox read-only --json -C <export dir>` and `< /dev/null`, or it waits forever on stdin.
   Keep the JSON log: its `command_execution` lines measure what the model read.
4. Read the answer as a claim. Run its input against the original and against the mutant.
5. Write the test yourself. It calls the code and asserts a value.
6. **Plant the mutant by hand and require red.** Restore the source and require green. Run Python with
   `PYTHONDONTWRITEBYTECODE=1 python -B`, or a stale `.pyc` answers for the mutant.
   **Plant against the one test you WROTE, with the rest deselected** (`-k <name>`, `--group <pat>`).
   A red from the whole file can come from another test, and then the plant proves nothing about yours.
   **Judge it on the failing assertion NAMES, never on a failing COUNT.** A count cannot tell a
   behavioural separation from a gate that reads the source text.
7. Run `capture-host/check.sh`. Name in the PR body each survivor the coder sized.

## Equivalence

- A "no such input" claim needs the input **space** stated, not a sample that found nothing. Ask what the
  value is PASSED TO before you accept "untestable".
- Before you write an entry, plant the mutant and show that the covering suite passes for a stated reason.
- **Never drop or weaken an entry on REFUTED alone.** The gate corroborates a kill with an isolated
  re-run; plant it as well. An orphan (a key no run generated) is an absence, not a refutation.
- An entry you drop lowers `RATCHET` in `capture-host/tests/test_equivalence_ledger.py`, in the same
  commit, with the reason in the message.
- A survivor that nobody judged stays a survivor. An excuse over an unprobed site hides it for good.
- **An inert control belongs beside every whole-suite plant.** Some gates assert a DIGEST of the file
  under test, so they red on a bare comment. Plant ` // inert control` on the same line, and read the
  mutant's verdict as the part the inert edit does NOT explain.

## The gate cannot see a kill in a child process

mutmut selects the tests for a mutant from the trampoline hits it records **in the test process**. A test
whose work happens in a `subprocess` records none, so it never runs against the mutants it kills: the kill
is real and the gate reports a survivor anyway.

- **Call the function IN PROCESS in the same test, before the subprocess witness.** Two lines buy the
  coverage the selector reads, and the subprocess stays the witness for what only another interpreter can
  show (a locale, `-X warn_default_encoding`, a stale `.pyc`). Prior art, with the reason in its own
  comment: `capture-host/tests/test_solid_night_inputs.py` ·
  `test_BOTH_sidecar_readers_declare_their_encoding_and_never_inherit_the_hosts_locale`.
- A `builtins.open` spy that reads the keyword off each call is the second remedy, and the only one when
  the claim is about the CALL rather than about a value (Heron, #6215).
- An `encoding="utf-8"` family is therefore killable. It is not "untestable by design".

## When a local run is justified

- Never on a module in `capture-host/tools/mutate-exclusions.json`. Those report NOT_APPLICABLE in CI by
  declaration. Read the file; each entry names what retires it.
- Otherwise take the rig lock, so two runs do not time each other out:
  `flock /tmp/claude-1000/mutate-rig.lock env PYTHONDONTWRITEBYTECODE=1 <venv python> tools/mutate_diff.py --base origin/main`.
  `check.sh`, `pytest` and `npm run check` need no lock.
- Check `df -h /` first. Remove your own scratch after the run.

## Measured

- Contention made false REFUTEDs: 15 entries read REFUTED on a loaded run, and the same 15 survived on a
  quiet run and under a hand plant. A session almost deleted the 15 entries (2026-10-05).
- Three concurrent local runs put the rig at load 31. Cost per glob rose 40 %, and a clean verdict became
  UNKNOWN with 5 timeouts (2026-10-05).
- One `mutmut` child on `capture.py` reached 9 GB RSS and at least 2 h, over the 8 GB limit (2026-10-03).
- A trial showed the test code of the coder to be vacuous, so the coder sizes and you write (2026-10-04).
- Nine of nine planted mutants failed the new tests on #3730. A plant that cannot fail proves nothing.
- Ten `encoding=` survivors in `nightcheck.py` were killed by a subprocess test and `mutate_diff` listed
  all ten; an in-process `builtins.open` spy killed the same ten and the gate saw it (Heron, #6215,
  2026-11-29). Two of 130 survivors read RED under a whole-file plant, from a DIFFERENT test.
- Five `oxydex-dsp.js` equivalences all read REFUTED on a whole-suite plant, counted as 21 failing against
  a pristine 20. A plant of one `// inert control` comment read 21 too: the moving assertion is
  `treatment-response · pinned yield`, a digest of the source file. Counting refuted nothing
  (2026-11-29, #10099 item 5).

Memory: `mutants-by-the-api-lane`, `codex-sizes-a-survivor-never-writes-its-test`,
`refuted-is-a-claim-plant-before-deleting`, `rig-mutation-runs-take-the-lock`,
`no-mutate-diff-on-capture-py-on-rig`, `a-vacuous-plant-passes-both-ways`.
