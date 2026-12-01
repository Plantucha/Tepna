---
bump: patch
type: fixed
---

`rebase-safe` now classifies a `delinkPreserve` page (`docs/Science.html`) as SOURCE and stops on a conflict there.

`tools/build-docs.mjs --list-owned` listed every docs/ page with a root twin, including the preserved ones.
But the builder never rewrites a preserved page's body (only its version footer), so no rebuild restores the
editorial text. The old answer let `--build-outputs` call the page GENERATED and auto-resolve it. A
preserved page is now left out of the owned list unless `--force-delink` is given. The Node test group
pins `docs/Science.html` as source and a normal served twin as generated.
