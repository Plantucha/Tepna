---
bump: patch
type: fixed
brief: none
---
Refuse a verdict that its own object contradicts.
`validate()` in `verdict.js` refuses a `PASS` whose judged quantity misses the threshold, when the result names that quantity after the criterion.
It also refuses an empty result, a second status field, a run instant that no calendar holds, a `within` pair in the wrong order and a commit that is a number.
