---
bump: patch
type: changed
---

The repo tracks six more unit files of the primary development machine. Two are the service and the timer of the daily repack, with its script `tools/repack-daily.sh`. Two are the service and the timer of the Shrike queue feeder. The other two are drop-ins. One moves the search index to `/srv/data`, and one limits the nightly fold to 6 GB of memory. The setup page of the hybrid search names the index drop-in.
