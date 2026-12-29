---
bump: patch
type: fixed
---

The capture-host finds a packet-arrival sidecar that stops after its first row. The check compared
nothing between two polls, so it found only a sidecar with no rows. Now it keeps the row counts of the
poll before. When the sample rows grow and the sidecar rows do not, it logs one warning and sends one
alert for the night. The check also reads the sample rows of a Polar device, which it did not read
before.
