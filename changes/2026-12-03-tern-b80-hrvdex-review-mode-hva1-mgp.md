---
bump: patch
type: fixed
brief: none
---

HRVDex review mode is now one mode. Three surfaces read it: the print rule, the export buttons and the next import (Tern batch 80, rows A1 to A3).

The print rule read `body > *:not(#hrvReviewCard)`. The card is not a child of `body`. The real chain is body, then `.app-shell`, then `main`, then the card. So the rule matched `.app-shell` and printed a blank page, the review card with it. The rule now marks each ancestor up to body as a keeper. It hides the non-keepers at every level of that chain. 

The card is not a keeper, so the rule never reaches inside the review itself.

The export buttons stayed live under the review card and wrote the ledger of this browser, not the file on screen. The bar now goes away while the card shows, and the app remembers its prior state. A later import or Clear restores the state the bar had. Each of the three exports also refuses by name, which covers the console route the bar does not cover.

The card survived the next drop, so one file's table sat under another file's review. A dropped or pasted import that is not an HRVDex export now leaves review mode first, as GlucoDex does.

The suite slices the three helpers out of the app and runs them against a stub shell. The stub carries the real parent chain. A source scan cannot tell a two-deep card from a one-deep one.

Source: Tern batch 80, rows A1, A2 and A3 (board #11915).
