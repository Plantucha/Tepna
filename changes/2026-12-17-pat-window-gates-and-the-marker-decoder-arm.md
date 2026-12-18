---
bump: patch
type: fixed
brief: none
---

Four analysis tools apply the gates that they print (Shrike 822, 828, 831).

- `pat-hrv-windows` and `pat-three-corner` rejected no window on artefact. Each read the length of a list that the beat cleaner corrects in place. So the share was 0 every time. Both now read the cleaner's flags through one shared module, `pat-window-gates`.
- `pat-hrv-windows` refuses a window that holds a clock step. It counts the rejected windows by gate, and prints the time at the night ends that made no whole window.
- `pat-drift-attribution` prints each rate with its anchor count and span. It does not use a rate that its producer declined. Two corrected legs read TREND REMAINS, with no band. A clock step inside the fitted span refuses.
- `pletha-marker-oracle` scores the decoder's marker rule beside the adjacency rule. It counts rows that it could not read, and a run that scored no file exits 2.
