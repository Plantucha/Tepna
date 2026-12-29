---
bump: patch
type: fixed
brief: none
---

`coupleRtoFoot` refuses beat times that are not finite or not in time order, and gives the reason. Before, one old foot at the end gave a match rate far above 1. `patDipEvents` refuses beat times that are not finite. Before, one such foot read as a noisy night. Feet that are only out of order stay accepted there, because the function sorts them.
