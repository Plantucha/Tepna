---
bump: patch
type: fixed
brief: none
---

Four mutation tools told the shell that a run had finished when it had not. A sweep that threw and a lane whose canary failed both ended on the word `finished`. So did a file with no tagged tests, and an unreachable local model. Each of the four left with status 0. Each now names what it did not examine. The exit code agrees with the words.
