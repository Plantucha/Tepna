---
bump: patch
type: fixed
brief: none
---

Six fleet gates now name an input that they did not read. Before, each one exited 0 or printed a pass.

- `absence-regression`: a refused range capture is a refusal, and the run exits 2.
- `argv-reads`: the scan names each unreadable tool, and a clean cross-check over one is UNKNOWN.
- `selftest-all`: a summary that counted 0 assertions is UNKNOWN, and the run names each uncounted green tool.
- `queue-doctor`: an unreadable PR classifies as `unknown`, so `pick` waits and `--report` exits 2.
- `run-check`: the green line names the scope note, and a refused `git status` is not a clean tree.
- `verify:codegen`: the registry generator compares in-process with `--check`, so a pipe does not hide its exit.
- `paper-claim-markers`: a stated `--base` that does not resolve gives UNKNOWN and exit 2.
