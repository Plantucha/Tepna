---
bump: patch
type: changed
brief: none
---
The nightly CPAP loop in capture.py now reads `cpap_harvest.outcome` for its state.

- Before, the loop kept its own copy of the rule. The manual pull in webmon.py already reads `outcome` (Tern batch 42, H2).
- Now one rule gives `error`, `partial`, `barren` or `ok` on both paths.
- A new test replaces `outcome` and checks that the loop publishes the state it returns.
