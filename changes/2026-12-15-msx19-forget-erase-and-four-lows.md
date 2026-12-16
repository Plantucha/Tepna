---
bump: patch
type: fixed
brief: RESIDUE.md
---

- Erase: a database delete that throws, or an absent `indexedDB`, now names each database as `unrequested`.
- Erase: the button counts an unrequested database as left, so it no longer says "Erased" over it.
- GlucoDex: a record with no analysable cell now gives a null episode count with the reason `no-analysable-cell`.
- Integrator: an HR agreement that compared no epoch now reads `ok: false` with the reason `no-compared-epoch`.
- PPG consensus: a channel without a sign no longer counts as a dissenter, in the browser and the core.
- CPAPDex: the full table now names the scored span under the residual AHI.
- CPAPDex: the full table now names the mask-on span under the large-leak share.
