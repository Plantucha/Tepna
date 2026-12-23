---
bump: patch
type: fixed
brief: none
---

Count patients, not nights, in the intervals of the study pages. The age and AHI regression page now takes its standard errors by patient. The glucose and HRV coupling page takes its pooled intervals from a patient bootstrap with a fixed seed. Each fit reads the t curve for its degrees of freedom. The bias page draws its bootstrap with replacement from a fixed seed. The cohort runner matches each detected low-glucose episode to a truth night in time.
