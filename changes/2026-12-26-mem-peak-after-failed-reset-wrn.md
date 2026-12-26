---
bump: patch
type: fixed
brief: none
---
Name an old memory peak on the line after a failed reset, too.

- The daemon reads its memory peak first and resets it afterwards. After one failed reset, the next line still held the
  old peak, and it had no reason. The memory series then showed it as the peak of that minute.
- That line now says that the reset failed on the line before. The memory series gives no peak for it.
