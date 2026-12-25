---
bump: patch
type: fixed
---
The OxyDex accuracy harness no longer counts a difference that it did not measure. Only the tests use this module, so no bundle moves.

An absent event list is not an empty list. Before, an event on the other side counted as masked or as invented. Now the five event counts are null, and `eventsReason` names the absent side.

An infinite metric value is not a number for the report. Before, it gave deltas of NaN, and the value passed each limit. Now that side reads null, and the delta names the reason `non-finite-base` or `non-finite-biased`. An infinite bias in `injectBias` now leaves each sample absent. Before, it changed each measured sample to 0 or 100.

An event with a NaN span or a reversed span did not match itself. Now a span is present only when its two ends are finite. A reversed span goes to `uncomparedEvents` with the reason `reversed-span`. An event on the other side with the same id goes there too, with the reason `counterpart-reversed`.
