---
bump: patch
type: fixed
---

fix(integrator): a file with no known end reads as "not known", not as "no shared time"

When the oximeter file or the heart file does not say when it ends, the page cannot tell if they share time.
It said that they share none.

- The row "Breathing", the cards and the charts now say "not known" and name the file.
- The page names a file with no date in the same way.
- An oximeter file with no oxygen dip gets that reason. A shared time of unknown length gets its own reason too.
- With each end known, "no oximeter and heart pair" stays.
- A value of the selected event and its unit stay on one line.
- The CSV button on the Files page has a contrast of 7.12 on the light theme. It had 3.01.

No number, limit or export changes.
