---
bump: patch
type: fixed
brief: none
---

The "Forget me" button now reads each saved key back after it removes it. A key that a
browser refused to remove lands in a new `kept` list, and the button names it. A page that
could not reach the local store says that it cannot tell. In both cases the page does not say
"Erased" and does not reload (Shrike 2515 A1).
