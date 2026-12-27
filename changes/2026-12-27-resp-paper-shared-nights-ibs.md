---
bump: patch
type: fixed
---

docs(papers): the respiratory-rate paper says why its error is smaller on the shared nights

The paper said that two runs cannot decide whether the refused windows explain the smaller error. A
second run now answers this. The paper gives the count of windows with a reference rate (8,244) beside
the counts that the current code (7,068) and the earlier code (8,057) answer. It says that the
comparison does not show a more accurate estimator, and it states the limits of the run.
