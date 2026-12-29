---
bump: minor
type: fixed
brief: none
---

A scrubbed export now keeps the signal-quality table, and the reason when a node wrote no table. Before this change the whole table left the file.

- Each part of the table has its own check. A part that nobody declared leaves the file, and `scrubDropped` names it.
- The label of an EEG channel and the unit of an EDF channel come from the input file. Only known electrode names and units pass. A channel with another label leaves the table. The report does not print that label.
- A sentence can quote the name of a companion file of the capture box. A sentence with a path or the file name of a recording does not pass. The address of a network or a device has the same effect. An at sign or ten digits in a row also stop it.
- Limits: the check of a sentence cannot see the name of a person in it. It cannot see a short serial number. No writer puts one there today.
- A fold of the three-sensor nights keeps this table too, so each new fold file is larger. The list of keys that the fold drops on purpose is shorter.
