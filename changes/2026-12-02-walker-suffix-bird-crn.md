---
bump: patch
type: fixed
brief: none
---

The PR walker now addresses each merge wake and each red note to the session that owns the branch. Before, it read only the `Fleet-Session:` trailer. Both Crane sessions sign `Crane`, so the notes for `-cr1` branches went to @crane, and crane-sonnet did not get them (#11149, #11165).

- `prBird(branch, body)` reads the 3-character branch suffix against the roster table `SUFFIX_BIRDS`. For example, `cr1` maps to `crane-sonnet` and `crn` maps to `crane`. An unknown suffix falls back to the trailer.
- The open-PR read and the merged-PR read both pass the branch name.
- The three sonnet sessions and Tern can now receive notes and wakes. Their herdr pane names and board names are the same.
