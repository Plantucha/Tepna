---
bump: patch
type: fixed
nodes: [ecgdex]
---

**ECGDex gives the coupling values no grade, reads QTc against the limits for the entered sex, and keeps a cleared page empty.**

- "CRC PLV" and "Coupling strength" have no target and no color. Heart rate and breath with no link give a PLV near 0.2, and the page called that a concern. The page now says that 0.2 can come from chance.
- The card no longer says that a fall of the PLV "raises confidence" in the surges. The export does not say it either.
- The page and the export name our own formula. They say how it differs from arXiv:2508.00773. The source arXiv:2605.18802 is gone.
- Both QTc values take one pair of limits: 450 and 470 ms for men, 460 and 480 ms for women. The page says when nobody entered a sex.
- The page converts an ECG file with a header in mV, V or nV to µV. Before, 1 mV was read as 1 µV.
- "Clear all" now also stops a file that the page still reads. Before, that recording could come back.
- "% Analyzable" says "night usable" only when 90 % of the beats are clean. An unmeasured share prints a dash and not "null%".

The calculation of the PLV and of the coupling strength did not change.
