---
bump: minor
type: added
apps: [OxyDex]
brief: none
---

OxyDex has the look of ECGDex: a menu at the side, and one page for each question. The pages are Whole Night, Oxygen, Pulse & Training, Sleep & Motion, All Numbers, Across Nights, Signal Quality, Files and Profile.

Each page starts with its number cards. A card gives the value, its evidence mark and the text of the old tile. A tile that moved to a card leaves its old place.

The Whole Night page has a time line with oxygen, dips, pulse, movement and awake time. Three charts are new: the lowest oxygen of each dip, the length of each dip and the time at each pulse rate. They draw values that the analysis had before. No chart draws a line across a gap.

Flags print in words. The exports, the filters and the search keep the codes. The Signal Quality page counts the gaps and the absent rows, and it does not call a night clean.

The score badges in the old header, the old phone menu and the button to the top of the page are gone. Their values stand on the cards. The full table is open on its own page at each depth. A saved review prints its clinical summary only, as before.

An axis label is whole at each width of the screen. The room at its left comes from the longest label, so "100.0" and "−1.00" print in full. The last value of a line stands at the right of its dot. An area is drawn only when its axis starts at zero. Oxygen is teal, the pulse is blue and movement is purple in the charts.

A night with no oxygen value or no pulse value says so, and no card counts 0 over it. An error in the drawing shows above all pages.

No page shows an amount of deep sleep. The rows stay, with a dash and the reason. The word "heuristic" reads "rule of thumb" in the text of the Apnea Bench.

No calculation, limit, evidence grade or export field changes. Both texts stand in `oxydex-fusion.js`, so the code identity of the export moves.
