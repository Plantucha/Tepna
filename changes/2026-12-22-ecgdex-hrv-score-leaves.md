---
bump: major
type: fixed
brief: none
---

ECGDex no longer has the `HRV Score`. It was a line on the `rMSSD` of one record, with no source. It leaves the page, the table and the export field `personalization.ansReadinessScore`.

The headline is now `rMSSD` in ms with its badge. One function grades each `rMSSD` on the page:

- the headline
- the tile
- the bench card
- the table rows `rMSSD` and `ln(rMSSD)`

The colour comes from the age reference, so a page with no entered age shows no colour. The flat limit `≥30` leaves these places. An `rMSSD` above 250 ms stays on the page and has no grade. In each case the page gives the reason.

The simple view of the page now keeps `rMSSD`. The page gives no training advice. An old export with the field still loads.
