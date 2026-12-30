---
bump: minor
type: fixed
apps: [ECGDex]
brief: none
---

The files of ECGDex now agree with its page.

The RR text file held the time across a gap as one heartbeat interval. That row now stays out. So does the time across a removed beat or a clock step, and the copied value of the first beat. The message states the count.

The JSON of the page names each refused 5-minute window with its reason, and it has the pNN50 of the whole record. The CSV says that rMSSD and pNN50 are values of the whole record. The page and the JSON say when a file length leaves out its cut edges.

The ECG strip counts hours of signal. The message of one night goes away when you open another night. No metric changed its value.
