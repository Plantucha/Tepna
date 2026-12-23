---
bump: patch
type: fixed
---
The night fold starts each ECG recording of a night at its own time stamp. Before, each join between two recordings moved the later beats one sample early. That is 7.7 ms for the chest strap, and the error added up over the joins. A night with one recording does not change. A gap with no valid length no longer hides the join after it. The fold leaves that gap out, counts it and warns.
