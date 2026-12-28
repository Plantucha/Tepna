---
bump: patch
type: fixed
---
One night whose seal fails with an error no longer stops the seal of each other night.

- **Before:** the error ended the poll, so each later night stayed without a seal. The status named no night.
- **Now:** the status shows that night as `UNKNOWN`, with the error as its reason. The other nights get their seals.
- **The next attempt** for that night waits like the one after a failed seal.
