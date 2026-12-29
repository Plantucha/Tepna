---
bump: patch
type: fixed
---

test(tools): an equivalence entry whose text is no line of its file turns the ledger test red

An entry of `tools/mutate-equivalence.json` excuses a surviving mutant. 80 of 389 entries held a text
that their file no longer had as a line, and no gate refused them. Such an entry excuses nothing today. It
can excuse a mutant that nobody examined, if the text comes back.

- The test now reads each JS entry and asks for a whole line. It cuts at 100 characters, as `mutate.mjs` does.
  Before, it read only the entries of the Python ledger that carry a `key`.
- The 80 entries are gone: 75 with a lost text, and 5 that held only a part of a line.
- 10 more entries lost their text on main while this change waited. They are gone too. 298 stay.
- `capture-host/tools/root-reads.json` names the three OxyDex files that the test now reads, so a change
  there runs the suite.

No DSP source changes, so no bundle moves.
