---
bump: major
type: removed
---

OxyDex no longer gives a cyclic desaturation index (CDI). The index counted the crossings of the mean plus or minus 2 SD. Steady cycles make the SD large, so a night with 60 cycles each hour read 0. The summary scored that 0 as its best part, and the mean score behind "Clean night" fell.

CDI is out of the score, the chips, the CSV, the guide and the export. A summary can now show a higher mean score for the same night. A reader of the `ganglior.node-export` that expects `rolling.cdi` finds no key, so this is a major change.

OxyDex still counts the desaturations and the periodic breathing episodes.
