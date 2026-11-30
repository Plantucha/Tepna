---
bump: patch
type: fixed
---

`papers/dead-ends.html` was the last paper in the claim-marker baseline, and
that baseline is now empty. The paper names no producing tool of its own: it is
a synthesis, and its masthead said that every figure regenerates from the cited
source paper's own named analysis tool.

Five of its walls cite a source paper that holds a committed record. A new
dated §4.1 reads those five records and gives today's value for each headline
figure, under 27 CLAIM markers. Two walls bind. Three do not reproduce:

- 2.1 calls the optical rMSSD arm unbiased in the mean at +0.3 ms. The record
  gives 3.31 ms (8.18 %), about 10 times larger, and limits of agreement about
  35 times the electrical arm rather than 22 times.
- 2.2 states an rMSSD penalty of +83 % (+34 ms). The record gives a median
  −10.29 % (−3.92 ms), which is the opposite sign. Its SQI falls 0.9855 →
  0.9766, not 0.90 → 0.78. The recall of 0.9609 does match.
- 2.5 states an ODI-4 slope of 0.23 at R² 0.93 against scored AHI. The
  committed run over 5136 records fits 0.107 at R² 0.25. The record holds no
  before-and-after pair for the baseline repair, so the wall's 0.42 → 0.69 has
  nothing to resolve to, and the record's 0.693 is an R² against a different
  reference.

2.3 and 2.4 bind. This unit edits no wall. Each wall states what its own run
gave, and this repository does not hold that run. The masthead sentence and the §4 bullet now
name §4.1, so a reader meets the measurement before the figures.

One shared assertion moves with it. `tests/dex-tests.js` held the live
owner-reason population at one row or more, as an anti-vacuity floor. Both
declared foreign baselines now read empty, so that floor could only pass if
somebody invented a debt. It binds to the read and to the arithmetic instead:
every declared baseline must resolve to its own number, and those numbers must
sum to the population the run publishes. A renamed container reads `undefined`
there and reds, which a hand plant confirms. `paper-reference-baseline.json`
forced the same move when it first reached zero.

`tools/residue-citations.mjs` carries the same floor in its own selftest, and it
moves the same way. It now accepts the paid state by name: a row, or every
declared baseline reading a paid debt. A renamed container lands in
`unreadable` and never in `empty`, so a silent rename with no named row still
reds. A hand plant measures that.
