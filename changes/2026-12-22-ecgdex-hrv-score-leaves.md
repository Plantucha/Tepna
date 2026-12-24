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

The colour comes from the age reference, so a page with no entered age shows no colour. The flat limit `≥30` leaves these places. These cases have no colour too:

- a record that is too short
- a correction rate above 20 %, or one that is not known
- an `rMSSD` above 250 ms

The value stays on the page, and the page gives the reason.

The simple view of the page now keeps `rMSSD`. The page gives no training advice. An old export with the field still loads.
