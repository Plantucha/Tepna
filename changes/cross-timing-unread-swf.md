---
bump: patch
type: fixed
brief: none
---

The cross-night blocks of PpgDex and MotionDex name the clock behind the per-day slope in `slopeTiming`. Two cases gave a wrong answer there.

- An item that names a timing source and carries no `ok` holds a verdict that nobody read. It counted as qualified. It now counts under the new key `refusalUnread`, and the basis reads `host-stamps-verdict-partly-unread`.
- An axis that wrote `ok: false` and no source token counted as unread only. Its refusal, its reason and its date now go into the census, and the basis reads `host-stamps-axis-unqualified`.

The repair is in `ppgdex-cross.js` and `motiondex-cross.js`. The shared engine region does not change. A fold where each item carries a source and an `ok` gives the same block as before, with `refusalUnread: 0` added.

MotionDex gave the qualified token for an empty list. It now gives no basis and a reason, as PpgDex does.
