---
bump: patch
type: fixed
nodes: [OxyDex]
brief: none
---

OxyDex reads a stored ring file to its real end.

- A second with no reading inside a finished file stays as a second with blank values. Before, the first one ended the night, and the page did not show the rest.
- The 48-byte trailer of a finished file is not read as samples. Before, a trailer with no end mark in front of it gave 16 false seconds.
- A file with no trailer still ends at the first record with no reading. The page now says how many later records look like readings.

A finished file with its end mark in the usual place gives the same rows as before.
