---
bump: patch
type: fixed
---

**PulseDex reloads its own series export as one card for each recording, and an export with no recording refuses.** The series export holds a list of recordings and no top-level recording. The review card read only the top-level fields. So it showed a dash for each of its 8 figures over two measured recordings.

The loader now gives each element a view of its own. It uses the same builder that writes the single-record export, and it computes nothing again. The card shows one banner, one series line with the count of recordings, one card for each recording and one disclaimer. The count carries its evidence disc.

An own export with an empty list, a list of nulls or no recording now refuses with `no-session`, as MotionDex does. Before, it showed an empty card under `ok: true`.
