---
bump: patch
type: fixed
brief: RESIDUE.md
---

OxyDex attaches an acquisition-evidence envelope even when the batch carries no ring-clock sidecar.
A refused night duration no longer shrinks the reset-suspect window to one instant.
T88, T85 and pRED-3p over no measured SpO2 second read null with a reason.
pRED-3p divides by measured seconds, so a gappy night no longer understates it.
The 30-min motion share counts read cells only, and the divergence share over no episode reads null.
