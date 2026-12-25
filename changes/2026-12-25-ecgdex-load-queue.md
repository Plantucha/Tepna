---
bump: patch
type: fixed
brief: none
---

Load the next ECG file after a file that gave no result. One file that the browser could not read, or that held no heartbeats, blocked each later file, and the page gave no message. The page now names each bad file and continues. Each drop also keeps its own gap file and seam file, so a second drop cannot change the result of the first. The page names a gap file that it could not read. A reset stops a load that is not complete.
