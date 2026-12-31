---
bump: patch
type: added
brief: none
date: 2026-12-31
---
**The name in a commit is compared with the name of the terminal pane.** `tools/pane-name.mjs` reads the name of the herdr pane. `guard-trailer.sh` compares it with the `Fleet-Session:` line, and `tools/pr-open.mjs` compares it with `--as`. A relay passes when the pane is the bird that pushes. A difference gives a warning with the correct line, and it stops nothing. The setting `NAME_CHECK` can change that to a refusal. A terminal with no pane name behaves as before.
