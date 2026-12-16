---
bump: patch
type: fixed
brief: none
---

Ten tools now give an honest exit code or a valid verdict object (WXT-18).

- `brief-gaps`, `board-share`, `importer-flag-probe`, `argv-reads` and `argv-survey` take their exit codes from `tools/verdict-exit.mjs`. A run that could not look now exits 2.
- `board-share` refuses an unknown `--arm`. A clean sheet over an unreadable query is now a SHORTFALL.
- `withdraw-fragment-verdict --json` prints a named NOT_RUN object on a refusal. Before, it printed `undefined`.
- `workflow-timeout-guard` gives a null result for NOT_RUN, so its verdict validates.
- `brief-gaps` and `robustness-rerun-ab` give a reason with a null commit.
- `mutation-excused-rate` refuses an absent, unreadable or empty collection. A record whose population does not add up is UNKNOWN.
- `brief-verified-by` refuses a `--base` with no ref after it.
