---
bump: patch
type: fixed
brief: none
date: 2027-01-02
---
**The nightly mutation crawl can finish a file again, and its report names each file with no result.**

- A built page that is older than its source no longer stops a sweep. Three test groups compare a fixture with the built page. They can find no fault in the calculation code, so a mutation run skips them by name. The normal gate runs them as before.
- The crawl again hashes only the test groups of a file. A loop that makes four groups had broken this split, so each new test on main restarted each sweep.
- A changed test no longer throws a whole journal away. Kills stay when their test group and their function did not change. Each survivor runs again.
- The sweep measures the memory of one worker, and it reads the memory limit of its own unit. It starts only as many workers as fit. Before, eight workers passed the limit, became slow and timed out, and the record lost true survivors.
- The file with the oldest attempt goes first. Before, two files at the front used each night.
- A refused baseline no longer counts as a complete sweep. Its old journal also cannot pass as a current one.
- The canary is the mutant that proves that a sweep can find a kill. It now runs on each night of a long sweep. Before, the third night dropped it, and the file still counted as complete.
- An old result always goes to a new archive number. Before, a stopped sweep could reset the number, and the next result was lost.
- The report names each file with no result, the reason and the age of its last result. It also names each result older than 14 days.
- The list of files gains `eegdex-dsp.js`.
- The sweep of MotionDex no longer runs the self-test of the Vrtet tool. That test held 1.4 GB in each worker. Eleven kills that the record gave to it were false.

No app code, calculated value or export changes.
