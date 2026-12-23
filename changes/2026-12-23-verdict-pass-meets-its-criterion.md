---
bump: patch
type: fixed
brief: none
---
Refuse a verdict that its own object contradicts.
`validate()` in `verdict.js` now holds a `PASS` against its own threshold. It does this when the result names the judged quantity after the criterion.
It also refuses these forms:
- an empty result;
- a second status in a field whose name states a result, such as `verdict` or `overall`;
- a run instant that no calendar holds;
- a `within` pair in the wrong order;
- a commit that is a number.

A `FAIL` whose value meets the threshold stays valid, because a control can fail it.
Four rules hold in `verdict.js` only: the threshold, the empty result, the second status and the order of a `within` pair.
`capture-host/verdict.py` still accepts those four forms, and its docstring now says so.
