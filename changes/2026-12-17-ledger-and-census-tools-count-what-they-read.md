---
bump: patch
type: fixed
brief: none
---

Seven ledger and census tools no longer pass over input that they did not read. The ledger merge keeps the other side's header edits and loosely padded rows. The closure check reports a key on a line that the walker cannot read. The citation check counts dotfiles and unit files. Each tool names what it could not examine and exits 2.
