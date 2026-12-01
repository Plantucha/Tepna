---
bump: patch
type: fixed
---

`guard-format.sh` and `guard-ruff.sh` skipped their check when `--help` or `-h` appeared anywhere in a
commit command. A commit message, a filename or a sibling `df -h` was enough. Crane counted 17 of 3141
commit commands in 91 transcripts (2026-11-25 to 2026-12-01) that got no format check for this reason.

Both guards now skip only when `--help` or `-h` is a leading flag of `git … commit` itself. The change
only makes the guards deny more often. Both hook self-tests pass. Crane wrote the diff (board #10601),
and the owner applied it on 2026-12-01.
