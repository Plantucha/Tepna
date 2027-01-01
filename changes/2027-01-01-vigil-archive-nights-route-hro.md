---
bump: minor
type: added
brief: none
date: 2027-01-01
---
**The box monitor serves the size, the second copy and the seal check of each night.** The new route `GET /api/archive-nights` gives one row for each night. The row holds the files and bytes, the time of the last verified copy and the last check of the seal. The route opens no file of a night and writes nothing. A value that nobody could read is null. No page shows the route yet.
