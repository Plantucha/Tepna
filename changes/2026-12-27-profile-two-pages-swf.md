---
bump: patch
type: fixed
brief: none
---
Profile: a save in one open page keeps what another open page stored.

- A page wrote its whole old copy of the profile at each save. A weight from one page was then lost when another page stored a height. A page now writes only the fields that it changed.
- After an erase in one page, a save in another page does not bring the erased values back.
- An open page shows its own old values until it loads again. If a person types such an old value again, the page sees no change and stores nothing.
