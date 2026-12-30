---
bump: patch
type: fixed
---

**The CSV of OxyDex uses the names of the page, and the page uses the spread of the JSON.** The cards "NSI Mean" and "SpO2 Night CV" divided by the count of the nights. They now divide by the count less one, as the JSON does. Both spreads go up, and the color of "SpO2 Night CV" can change with it. Its limits stay.

Two rows of the CSV had a wrong name, and they are "Nadir >91%" and "Nadir <88%" now. The section of the hypoxic load had the name of a paper, but the formula is our own. Its title now says so.
