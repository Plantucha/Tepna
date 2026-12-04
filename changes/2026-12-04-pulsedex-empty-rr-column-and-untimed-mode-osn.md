---
bump: patch
type: fixed
brief: none
---

PulseDex builds no beat series from an empty interval column. A record with no stamp names no time of day (Tern batch 105 A1 and A5, unit RC-1).

A delimited RR file with a blank interval cell on every row took the bare-number road. That road read each stamp as six numbers. The year sat in the accepted band, so 40 rows gave 240 values and a usable series.

The bare-number road now runs only for a text with fewer than two delimited rows. A file with a header and an empty interval column gives no series. Its reason starts with `rr-column-empty` and states the row count. A headerless delimited file keeps the reason it had.

The recording classifier named a short record with no start time `morning`. An absent hour now gives `spot`. A record with a measured hour before 11:00 stays `morning`, and that includes hour 0.
