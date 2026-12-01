---
bump: patch
type: fixed
---

Three capture-host verdicts now report the population they measured.

- `loss_audit.night_verdict`: `checked` counts the devices the loss fraction is measured over (those with a
  measured worn span). A readable device with no worn evidence, or no worn span, is now `excluded`.
  `result.excluded_reasons` names each excluded device and the reason.
- `parse_dat.consistency_verdict`: the mean band, `bands_violated` and the status read one unrounded mean.
  A FAIL can no longer show `bands_violated` 0.
- `parse_dat.consistency_verdict`: the NOT_RUN with no trailer reports `checked: 0`.
