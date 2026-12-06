---
bump: patch
type: fixed
brief: none
---

- The wear-end audit reads a removal at the file end as a doff. A Verity stops its stream about 10 s after it leaves the skin. Thus a removal never held the 300 s of not-worn decisions that the daemon-vote witness needed.
- A not-worn run that holds to the file end now ends the wear at its first stamp. The witness is `daemon-not-worn-at-end`.
- This witness changes only an end that is not a doff already. A lone not-worn decision that a worn decision follows ends nothing.
- Night 2026-12-02 now reads a Verity doff at 04:24:33, not `quiet-end-unclassified`.
