---
bump: patch
type: fixed
brief: none
---

fix(integrator): the event coupling names what it cannot tell

- Short pieces of overlap can hide a true link, because shifted copies come back to the real order. The coupling
  counts these copies. When they can hold the p-value above the limit, the Integrator does not call the
  result usable. A link that it finds in such pieces stands.
- A coverage bound that is absent is no longer the year 1970. The result gives the number of refused spans.
- With no shifted copy at all, the result is underpowered, and the largest possible lift is absent.
- The header of the module names one more limit: two independent series that come in groups pass the limit in
  more than 5 % of the runs.
- The header also says that the last run on real nights used clocks that were not aligned. The question if event
  classes couple is thus open.
