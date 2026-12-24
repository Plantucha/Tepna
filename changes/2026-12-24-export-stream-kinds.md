---
bump: patch
type: fixed
---
The three night exports (EDF, XDF and BIDS) refuse a stream kind that they do not know, and they name it. Before, the option `--streams` dropped a wrong kind with no word, so an absent stream looked like a stream that the night did not record. A space beside a kind no longer drops it.
