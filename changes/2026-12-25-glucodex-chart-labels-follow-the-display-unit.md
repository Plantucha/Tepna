---
bump: patch
type: fixed
---

**GlucoDex chart labels follow the display unit.** A read of `glucodex-render.js` found two faults, and each one has a test.

- The dawn chart and the carbohydrate chart now write their axis labels in the display unit. Before, in mmol/L the axis gave raw mg/dL numbers below a header in mmol/L. The points and the stored values stay in mg/dL.
- The title of each AGP column now gives its median in the display unit and names the unit.
- Two limits in the patterns card, 70 and 20 mg/dL, now follow the display unit.
