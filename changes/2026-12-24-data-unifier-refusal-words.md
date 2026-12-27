---
bump: patch
type: fixed
brief: none
---

The Data Unifier now says why a click on "emit" gave no export.

- When OxyDex refuses a coarse oximeter file, the card prints the reason. Before, the card said that the signal type had no emitter on this page, which was false.
- When an analysis stops with an error, the card prints the message. Before, the click did nothing that a reader could see.
- When an analysis gives no result and no reason, the card says that. Only OxyDex names its refusals today.
