---
bump: patch
type: fixed
brief: none
---

CPAPDex now shows the difference between the live recording and the SD card with the sign that its label states. A value above 0 means that the live recording reads higher. Before, the sign was the opposite.

The compare card of the pressure channel now states cmH₂O. Before, it stated L/s and used the colour limit of the flow. The pressure difference has no colour now, because no limit exists for it.

The compare card now prints the correlation at the best time shift. A low value can mean that the two clocks differ by more than the search covers. The red note about the scale names this cause also.

The full table now reads the seven ventilation rows from the whole night. Before, it showed the first session only.

The seal score of a night now weighs each session by its leak samples. Before, a session of a few minutes counted as much as a session of seven hours. The score now has the grade "heuristic".

When the leak is large and the AHI is low, the note now says that the low AHI is also in doubt.

The reference page now gives the adherence rule of the CMS fact sheet, which uses 30 consecutive days.
