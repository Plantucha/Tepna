---
bump: patch
type: fixed
nodes: [hrvdex]
brief: none
---

Four HRVDex surfaces that read an absence as a measurement now state the absence.

The export road computed the second Poincaré width over a clamped radicand, so a pair the engine
refuses published `0` beside an `sd1` of 42 ms. The engine derives the same quantity and refuses a
negative radicand, because no interval series gives one. The export road now answers `null`, which
is the refusal this road already carries for every other absent term.

The high-stress bar counted the days that carry a subjective score, under an axis and a heading
that both say days. One scored night of one and one of twenty therefore drew the same bar. The
month's scored-day count now travels beside the count, and the bar states that population.

The high-stress table cell read a measured `0` through a truthy test, so a day measured as not
high-stress and a day with no scores both printed the grey dash. Every sibling column separates the
two. The cell now says NO for the measured zero and keeps the dash for an absent value.

The chart badge pass skipped any card whose canvas is absent from the grade map, so a deliberate
exclusion and a forgotten key were the same silence. The map now declares each exclusion, and an
unmapped canvas names itself once.

The four fixes add 43 assertions. Each patch record states its own run on the code before the fix:
4, 2, 6 and 5 failing assertions, one set per fix.
