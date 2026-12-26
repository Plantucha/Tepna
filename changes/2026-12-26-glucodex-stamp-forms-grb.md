---
bump: minor
type: fixed
---

GlucoDex reads the date forms of LibreView, and it says when it assumes the day order.

- A date with hyphens now parses, day first or month first. A 12-hour time with AM or PM parses too. GlucoDex refused such a file before.
- A hyphen date follows the rule of a slash date. One day above 12 proves the order for the whole file. A file that proves both orders refuses those dates and counts them.
- A file that proves no order still reads month first. The page now shows a note, and the export carries `dayOrderAssumed` with the order and the count of readings.
- The food log follows the same rule and shows the same note.
