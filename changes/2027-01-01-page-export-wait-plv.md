---
bump: patch
type: fixed
brief: none
date: 2027-01-01
---
**The page-and-export test of the Integrator no longer ends with "could not look" on a busy machine.** Its wait for a file used a call that the content rule of the page refuses from the second look on. The test now looks again with a call that the page permits, and a self-test keeps the old call out.
