---
bump: patch
type: fixed
brief: none
---

Read upright and side from the correct axes of the Polar H10. X runs along the body, and Y runs from side to side. MotionDex and ECGDex had the two axes the other way round. So a person on the side read as upright, and an upright person read as on the side. Supine and prone do not change, and the tilt angle does not change.

A strap can sit upside down, so both signs of X are upright. The label "Head-down" is gone, and no app names a left or a right side. MotionDex now exports `dwellFrac.lateral`. The old keys `left` and `right` stay and hold null.

A device with a mount that is not known gets supine and prone alone. Each other direction is `unknown` with the reason `mount-unknown`. The Integrator counts such a time as not supine, as before.

`tools/vrtet-score.mjs` reads the same rule. It accepts a rotation and its half turn about Z as one answer, because no label tells them apart. It refuses a reference name that the rule does not have, and it gives that name.

An export now holds `postureRule`, the version of the rule. MotionDex writes it in `motion`, and ECGDex in `timeseries`. A file with no such key holds the labels of the first rule, or no posture. The key `postureMount` stands beside it. It holds `h10-strap`, or null for a mount that is not known. The summary export of ECGDex now gives the reason beside each position.

An export from an earlier version keeps the old labels. Load the recording again to correct them.
