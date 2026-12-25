---
type: fixed
bump: patch
---

The CPAP card harvest accepts a file that is truly empty. The card must declare a length of 0, and the listing must print a zero size. Before, each run fetched such a file again and reported an error.

The Verity mode tool reads a `streams` list in each form that YAML allows. Before, a list with one stream on each line gave no stream warning. The edit also put the new key inside such a list, and the write check then refused the edit.
