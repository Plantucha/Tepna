---
bump: patch
type: fixed
---

**OxyDex uses the default age of the other apps, and it counts empty readings as a gap.** With no age in the profile, OxyDex took 49 and the shared profile took 42. OxyDex takes 42 now, and each number from it still says "assumed". A file can hold rows with an empty oxygen reading. The count of the gaps read such rows as recorded, so a night with a long hole said "Clean". The count now runs from one reading to the next one, as the coverage does.
