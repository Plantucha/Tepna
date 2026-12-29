---
bump: patch
type: fixed
brief: none
---

The ten tools that build the test fixtures again now refuse a flag that they do not read. The tool that starts them does the same. Before, each tool looked only for `--check`. A wrong flag, `--help` included, started the normal run, and that run writes. Now the tool stops with exit code 2 before it reads a file.
