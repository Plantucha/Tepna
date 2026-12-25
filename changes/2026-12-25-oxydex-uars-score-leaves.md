---
bump: major
type: changed
brief: none
---

OxyDex: the UARS score leaves (#25122, card 8).
No source gives its four criteria or its count of 0 to 3.
The fields `patScore.uarsScore` and `patScore.uarsLabel` leave the summary and the node-export, with the CSV rows and the guide card.
The Cheyne-Stokes score in `patScore` stays.

The UARS score also gave 3, 6 or 9 points to the ranked list of the night summary.
`overallScore` is the mean score of the five highest items of that list.
When the UARS item was in the five highest, the sixth item takes its place, so `overallScore` stays or falls.
On a night with five or fewer ranked items, `overallScore` can also rise, because the mean has one item less.

The one-line impression changes too.
It no longer adds the UARS qualifier at 2 or 3 indicators, so the next qualifier in the list applies.
When the UARS item was the lead or the second finding, the next ranked item takes its place.
