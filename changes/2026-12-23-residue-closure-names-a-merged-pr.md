---
bump: patch
type: fixed
brief: none
---
Hold each residue closure against the merged pull requests.
`tools/residue-ids.mjs` refuses a row that a branch closes as `fixed #N` when no commit in the history lands that number.
It also refuses a row that goes back to `OPEN` after `fixed`, `withdrawn` or a brief.
