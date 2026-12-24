---
bump: patch
type: fixed
---

**The CPAP link guard refuses when the default route was not read, and the manual pull uses the interface and the fetch limits of the config.** A route probe that fails is no longer read as "no default route". A box with no default route tears the link down when the card interface holds the route after. The teardown gets the same control directory as the association. A device table that was not read blocks the pull; an empty table permits it. The result names each requested night that the card does not hold, in `nights_absent`.
