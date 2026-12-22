<!-- SPDX-License-Identifier: Apache-2.0 -->
---
bump: patch
type: fixed
---
`tools/cpap-sa2-agreement.mjs` skips a night when the ring or the SA2 session has no start stamp, and names it as "no stamp". An absent ring stamp became 0, the clock offset became 0, and the tool printed a lag with no stamp behind it.
