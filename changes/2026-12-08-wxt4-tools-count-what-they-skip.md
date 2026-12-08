---
bump: patch
type: fixed
brief: none
---

WXT-4 fleet tools now count what they did not examine.

- `secret-scan`: the population excludes each file that the scanner skipped, and each merge commit whose resolution no rule saw. The tool reads the skips from the scanner's own trace log. A refusal now deletes the private-term config before it exits. A term that TOML cannot hold refuses with a verdict.
