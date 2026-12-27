---
bump: patch
type: fixed
---

fix(cpapdex): the oximetry coverage, the session minutes and the share outside the band carry a badge

- The registry has five new entries: `oxiCoverage`, `maskOffMin`, `offMaskGapMin`,
  `sessionOverlapMin` and `cmpExcursion`. Each one has the grade `measured`.
- The badge stands before the number on the page. An absent number has no badge.
- A single session with no stated coverage prints a dash. The page printed 0 % before.
- The guide lists the five entries.
