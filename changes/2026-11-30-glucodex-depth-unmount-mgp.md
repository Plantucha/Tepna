---
bump: patch
type: fixed
---

Unmount the GlucoDex depth selector, and drop the dead profile mount arm.

GlucoDex painted the shared Core/Advanced/Research pill and revealed nothing with
it. The shell tagged 0 elements `data-tier="secondary"` or `data-tier="research"`
and carried no `body[data-mode]` disclosure CSS, so a click changed no pixel on
the page. The one effect that survived was on the other nodes: `applyTier` writes
the fleet-shared `dex_depth_tier` key, so a reader who chose Research in GlucoDex
retuned OxyDex, PulseDex and HRVDex from a page that showed them no change. The
selector and the empty `#modeBar` group are both gone, and a comment names the
two things a re-mount owes.

Tagging was the other candidate repair. `glucodex-registry.js` does declare depth
for 42 metrics, 17 `advanced` and 17 `research`, so the policy data exists. The
DOM tagging does not, and authoring it hides reader-facing tiles, which is a
worse failure than a dead control and a unit of its own.

`dex-profile.js` resolved its default mount through
`getElementById('pbody') || getElementById('profileBody')`. All six carrier
shells carry `profileBody` and none carries `pbody`, so the first arm answered
null on every load and read as a second supported mount point. This change
removes that arm.
`dex-profile-selftest.html` keeps its own `#pbody`, and it passes `mount:'pbody'`
explicitly, so it never used the fallback.
