---
bump: patch
type: fixed
---

**The Muse device clock keeps its length across a silence, and one lost control fragment no longer hides the later replies.** The tick of the headband folds at 0.268 s. Before, a silence with lost packets of more than 0.134 s lost whole folds, and the clock could step back. The motion file holds no packet header, so no reader could repair it.

The recorder now reads the whole device time of the packet header after a break in the packet counter. The EEG record index must confirm the step, because the first packets of a stream can carry a stale header. A step longer than 2 s also needs the host clock.

A control reply with a lost fragment is now dropped, and the replies behind it are read. A brace inside a text value is text.
