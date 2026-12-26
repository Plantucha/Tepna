---
bump: patch
type: fixed
brief: none

**A stored Polar pull that lost something now says so.**

The Polar sensors, `polar_psftp.py`:

- A retry keeps the files of the first attempt in `new_files`, with their digests.
- The pull does not write a file name that goes outside the output folder. The manifest names it in `refused`.
- A clock reply that is cut, or that has no hour, minute, second or date, gives no time.
- The CLI exits 1 when a recording is not whole.

The capture daemon publishes `refused`. The Polar pull button of the monitor shows a pull that is not whole.

The evidence envelope, `acq_evidence_polar.py`: a pull with a refused name is PARTIAL.

The mirror tool, `polar_mirror.py`, uses the same folder rule as the pull. A name with two dots that stays in
the folder is an ordinary name.

A Polar pass says `data_left` when a file came back short, or when it could not list a session or a folder.
A refused name comes back on each pass, so it does not set `data_left`.
