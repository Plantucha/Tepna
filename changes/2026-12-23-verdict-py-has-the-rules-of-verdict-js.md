---
bump: patch
type: fixed
brief: none
---
The Python verdict check on the capture box now has the rules of `verdict.js`.
`validate()` in `capture-host/verdict.py` refuses these forms, as `verdict.js` does:
- a `PASS` whose judged value does not meet its own threshold;
- an empty result under `PASS`, `FAIL` or `SHORTFALL`;
- a second status in a field whose name states a result;
- a run instant that no calendar holds, or one in a different form;
- a `within` pair in the wrong order;
- a required string that holds only blanks.

One list of made-up objects, `capture-host/tests/vectors/verdict-cases.json`, holds the two checks to the same answer. A test in each lane reads it.
