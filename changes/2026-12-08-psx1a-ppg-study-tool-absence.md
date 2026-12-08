---
bump: patch
type: fixed
brief: PPGDEX-ALGORITHM-DEEP-DIVE-2026-07-21-BRIEF.md
---

Three PPG study tools no longer read an absent measurement as a zero. A refused channel offset, a night with no gain step and a null median each say so. The autogain discriminator reads the blocks beside a step rather than the blocks that carry it. The status it decides now leaves with the process.
