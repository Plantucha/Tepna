---
bump: patch
type: fixed
brief: none
---

Four tools now emit a valid verdict on an arm that threw or misstated its population (Tern batch 41, V11).

- `qwen-lead-check.mjs`: when the check drops every lead, the verdict is UNKNOWN with a reason that names the drops. Before, it was a PASS over checked 0. The CLI now validates the object before it prints it.
- `probe-child-death-codes.mjs`: `checked` counts the disk cases only. The two controls stay in `result.controls`, because the criterion counts disk deaths.
- `pr-compliance.mjs`: a NOT_APPLICABLE arm carries a null result. Before, `verdictOf` threw on both such arms under `--json`.
- `ppg-channel-combination.mjs`: the NOT_RUN arm carries a null result. Before, the tool exited 2 with no object.

Each fix has one selftest assertion. A hand revert of each fix turns its assertion red.
