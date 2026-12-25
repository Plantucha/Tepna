---
bump: patch
type: fixed
---

fix(tools): the adoption check reads a sample of `xerj-load`, and the row holds no cap

The adoption check ran `tools/xerj-load.mjs --dry-run --json` over the full cache. That walk took
109 s in October and 341 s on 2026-12-25. Its cap of 240 s did not last, and each full gate on the
rig paid for the walk.

The check reads the shape of the verdict only. The row in `tools/verdict-adoption.json` now adds
`--limit 50` and declares no `timeoutMs`. Tern measured the slice at 2.5 s at load 67 (board
#25666 section 5). The note of the row says that the sample proves the contract of the verdict,
and not the full index.

No committed row declares a cap now. The selftest of `tools/verdict-adoption.mjs` asked for one
row or more with a cap. It now accepts zero rows and names the count.
