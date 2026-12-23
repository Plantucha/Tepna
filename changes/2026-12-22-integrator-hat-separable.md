---
bump: minor
type: fixed
---

The three-cornered hat of the Integrator always named the sensor with the largest error variance as the noisiest one. It did so also for three equally good sensors. It now names a sensor only when that sensor is separate from both others. When it is not, the card and the note say "not separable at n = …" and mark no sensor. When the largest is also not separable from the smallest, the reconciled value uses equal weights and says so.

The rates come from synthetic nights. With three equal sensors, the hat names a sensor in 5 % of the nights at most. With 96 epochs, it names a sensor that has three times the error of the others in more than 85 % of the nights.

A sensor whose error the fit pushes to zero now reads "not resolved". The export adds `loudest`, `separation`, `culpritReason`, `weightsBasis` and `unresolved`. The field `culprit` can now be null. The question of the field is the same: which sensor is the noisiest. Null means that the hat refuses to name one.
