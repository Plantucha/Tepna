---
bump: patch
type: fixed
---

`tools/land-pr.mjs` reads its PR number correctly, and it waits when GitHub blocks a merge.

The tool took the first argument with only digits as the PR number. The value of `--timeout-min` or `--interval-s` could thus become the PR. The tool now skips the value of each flag. No number, two numbers or an unknown argument gives the usage text and exit 2.

A merge state `BLOCKED` with green checks gave a merge call, and three refusals ended the run with the PR open. That state now waits, and the deadline ends the run with exit 3. A draft waits also, because the walker undrafts a PR. The text of a failure names only the required checks as required, and gives an advisory failure apart.

`tools/release-due.mjs` refuses a distance that it cannot trust, and it does not call a launch a success.

A failed fetch now gives exit 2. Before, the tool counted the commits of an old `origin/main`, and it could start a release from that count. A release tag more than one hour after the clock gives exit 2 also. The verdict of a detached launch is `UNKNOWN` and names the log, because the run does not see the end of the chain. The field `mode` is `null` when the run launched nothing.
