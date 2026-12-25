---
bump: patch
type: fixed
---

`tools/xerj-load.mjs` now starts one `ctags` child for each window of 256 files, and not one child for each file. A full load had about 2,800 serial children. On the loaded rig, most of the wall time went to the wait between them (board #25688). The tool reads, counts and loads the same entries as before, also under `--limit`.

A file gets scopes only when ctags reads it and writes a `file` tag for it. A file with no such tag gives null, as absent ctags or a failed run does. We compared the old and the new call on the 2,821 code files of the search cache that are not JavaScript. 2,458 files have equal scopes. The other 363 are Swift files, and ctags has no Swift parser: the old call gave an empty list, and the new call gives null. The two values give the same documents, because a chunk gets a `symbols` field only when a scope encloses it.

On that run the scope step took 8.9 s with the new call and 156 s with the old call.

We also ran the whole tool with `--dry-run --json`, old and new in turn, in one worktree. At a load of about 52, the old tool took 932 s and the new tool took 346 s. At a load of 18 to 36, the old tool took 68 s and the new tool took 102 s. The system CPU time went from 20 to 33 s down to 4 to 5 s. The rest of the wall time does not come from ctags. With `--limit 300`, the old and the new tool give equal JSON.
