---
bump: patch
type: fixed
---

The bundle builder stops on a script or a stylesheet that it did not inline. Before, it read `src="…"` in double quotes only. A tag with single quotes, no quotes or a space before `=` stayed an external file, and both hashes covered an empty body. The builder also no longer reads `data-src` as `src`. No bundle changes: the 12 sources give the same bytes under the old and the new builder.
