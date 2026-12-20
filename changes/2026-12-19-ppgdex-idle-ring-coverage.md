---
bump: patch
type: fixed
brief: PINNED-SPAN-POPULATIONS-2026-09-18-BRIEF.md
---

PpgDex no longer counts an idle ring as covered time. The ring holds the value 100 when it finds no pulse. That value is the middle of its range, so the floor census did not see it. A run of 200 samples or longer at one value now costs coverage, and `analyzablePct` falls with it. A run at the ceiling still costs none.

On 169 archived ring files of 1 h or longer, 147 hold such a run. The median share is 0.23 % of the file, and the largest is 4.4 %. In a shorter file it can be most of the record.

`tools/stuck-run-lengths.mjs` reads the ring stream too (`--stream ring-ppg`). It names the values that reach the cut.
