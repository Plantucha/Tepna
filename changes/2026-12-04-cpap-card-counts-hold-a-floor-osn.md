---
bump: patch
type: fixed
brief: none
---

# The CPAP card counts hold a floor in their test

- One capture-host test held the file count and the record count of the CPAP card to equality. The card writes each night, so the test became red on each refresh of the dictionary, with correct data.
- The test now holds the two counts to a floor. A count below the floor shows a different card or a wipe. The declarations of the container stay equal.
