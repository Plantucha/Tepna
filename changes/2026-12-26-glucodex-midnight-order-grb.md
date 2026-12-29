---
bump: minor
type: fixed
---

GlucoDex reads the day order of a file from a midnight, when no day in the file is above 12.

- Two neighbour readings across midnight are minutes apart in one order and a month apart in the other. GlucoDex now takes the order that keeps them together.
- The two readings must be at most one hour apart. A file with a longer pause at each midnight still reads month first, and the page still says so.
- A file whose midnights prove both orders refuses those dates and counts them.
- The rule is in section 3 of the Clock Contract. It binds GlucoDex only.
