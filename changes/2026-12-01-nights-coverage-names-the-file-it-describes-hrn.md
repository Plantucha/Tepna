---
bump: patch
type: fixed
brief: none
---

The Nights page called one file's coverage the night's.

`nights_index.night_entry` measures the LARGEST primary file of a node, because a stats pass reads
every stamp and the request holds a time budget. `coverage` is therefore `1 - gaps / span` over that
one file's own first-to-last span. A night of three sessions published a ratio that covered one of
them and said nothing about the other two.

Three reader-facing texts then named the night as the denominator: the overview sentence ("how much of
the night that device covered"), the glyph legend ("≥ 95 % covered") and the drawer's device facts
("% covered"). A reader cannot audit a ratio whose denominator the page misnames.

## The count travels beside the ratio

Owner ruling 2026-09-17 holds here: a discontinuity refuses, and reduced coverage ANNOTATES. The ratio
is a true measure of the file it describes, so it stays, and the entry now says how many files the
night holds:

- `night_entry` publishes `primaries`, the number of primary files the night holds for that node. It
  reads `null` where no pass measured anything, never 0 and never 1.
- `nOneOf` annotates the figure with "1 of 3 files" on the night cell and in the drawer. One primary
  file carries no annotation, because "1 of 1" states nothing.
- The three texts now say whose span the share is of, and the hint says it is never the night's.

Four tests carry this. Two run `night_entry` over a night of three sessions and over one of a single
session. Two execute the shipped `nDevCell` and `nDrawer` under node, because a source scan cannot
tell a string that is built from one that reaches the reader. Each wording site carries its own
assertion over the clause that held the false claim, so a revert of any one of them reds on that site.
