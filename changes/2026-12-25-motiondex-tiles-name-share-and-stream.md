---
bump: minor
type: fixed
nodes: [MotionDex]
brief: none
---

The MotionDex tiles name the share and the stream that each figure stands on.

- **Respiratory rate:** the tile prints the share of the recorded windows that gave a rate. The breath count shows only when each recorded window gave one.
- **The export** has two new keys under `motion`: `respRateCoverage` and `respRateCoverageReason`.
- **A chest block that refused** now gives its reason in `respRateReason`. Before, the export held a null with no reason.
- **Effort chart:** an amplitude of 0 draws the lowest bar. Before, a flat chest drew full bars.
- **Movement chart:** an epoch with a reason reads "refused" and the reason. "Not recording" stays for an epoch with no reason. The card counts the constant-magnitude epochs.
- **Signal quality:** each figure names its stream. A drop with a chest sensor and an arm or wrist sensor shows one figure for each.
- **Supine time:** the caption reads "share of recorded epochs" and no longer names a treatment target. It names the arm or wrist ACC when the posture comes from there.
- **Review of a stored export:** the movement tiles print the stored reason of a refused block.
