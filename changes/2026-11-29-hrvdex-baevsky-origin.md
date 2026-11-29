---
bump: patch
type: fixed
brief: none
---

Refuse the Baevsky adaptation potential over profile numbers the wearer never entered.

Five of the seven terms come from the profile, and the shared record resolves every empty field to a
population default. The five `*Known` flags tested the resolved number, so they read true on a record
with no entries.

The flags now read the ORIGIN of each input. One substituted term refuses the whole value, and the
reason names that term. The derived panel already gated its own card on these flags, so its refusal
now fires too.
