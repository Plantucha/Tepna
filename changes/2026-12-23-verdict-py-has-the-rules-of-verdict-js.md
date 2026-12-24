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
- a required string that holds only blanks;
- an integer above the float range where the contract wants a number;
- shares whose sum is not 1.

One list of made-up objects, `capture-host/tests/vectors/verdict-cases.json`, holds the two checks to the same answer. A test in each lane reads it.

The Python check now accepts a key that the contract does not name in `population`, `criterion` and `producedBy`. `verdict.js` accepts such a key too. The Python check also accepts a count written as `1.0`. `verdict.js` now refuses a run instant in year 0000. It no longer refuses a contribution key such as `constructor` as a key listed twice.
