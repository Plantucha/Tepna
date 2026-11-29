---
bump: patch
type: fixed
brief: none
---

Read the QC-poll JSON-retention guard as a slope over two run lengths, never as an exact zero at one.
A `tracemalloc` lineno diff cannot tell whose decode it counted, so a warm cache another test filled
inside the window billed the poll path and reddened the guard by order alone.
