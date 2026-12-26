---
nodes: []
bump: patch
type: fixed
---
The update watch keeps a list of the releases that the fleet refused.

A release was ready when it was newer, old enough and on the correct channel. No condition read a refusal, so the watch offered a refused release again on each run. Each entry of the new list has the version, the reason, the date and the board entry.

The table and the verdict show such a release as refused, and it does not turn the status red. A newer release is a new offer. The first entry is rc.107 of xerj, which cannot read the format of our index.
