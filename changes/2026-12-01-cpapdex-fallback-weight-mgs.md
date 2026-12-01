---
bump: patch
type: fixed
---

The CPAPDex legacy cross-night fallback no longer weighs a night with no mask-on hours as a full night.

`nightWeight` answers `null` for such a night, and the engine reads a null weight as 1. The fallback
now floors the absent night at 0.05 and publishes `weightAbsentCount`, as `ecgdex-cross.js` does. The
shipped bundle loads `crossnight-envelope.js` first, so it never ran this arm. A direct call or a
partial bundle did.
