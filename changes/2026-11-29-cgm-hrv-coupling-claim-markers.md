---
bump: patch
type: changed
brief: none
---

Bind the CGM-HRV coupling paper's reproducible numbers to a fresh paper-scale measurement.
`papers/cgm-hrv-coupling.html` stated its results with no CLAIM marker anywhere in the page. A re-run
at 6,000 patients and 48,471 nights reproduces 29 of the stated figures, and the paper now binds each
one to `analysis/published-numbers/cgm-hrv-coupling-2026-11-29.json`. Eight further groups of numbers
carry no marker and the record says why for each. One restatement of the between-patient coupling does
not reproduce: the run gives -0.226, which rounds to -0.23 rather than the stated -0.22, and the record
logs both. The grandfathered baseline shrinks from 9 entries to 8.
