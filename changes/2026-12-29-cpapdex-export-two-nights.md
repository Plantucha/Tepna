---
bump: minor
type: fixed
apps: [CPAPDex]
brief: none
---

The CPAPDex JSON holds each loaded night. Before this change, a page with two loaded nights saved only the latest one. A file of two nights has no trend, because a trend needs three nights.

The CSV gives the oximetry values of a night with two or more oximeter sessions. It left those cells empty before. The values are the pooled ones that the page shows. When only some of the sessions give an ODI, the last cell names the count and the reason. One test held the empty cells as correct, and it now holds the pooled values.

The lowest and the mean SpO₂ in the CSV have the same digits as the page. The JSON keeps the full value.

The header of a loaded file with more than one night shows the first and the last date.
