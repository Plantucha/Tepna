---
bump: patch
type: fixed
brief: none
---

Give the seam count as unknown, with the reason `seam-sidecar-unreadable`, when PpgDex or PulseDex gets a seam sidecar that has no parameter line, no column header, no final line and no data row. Before, PpgDex gave 0 seams for such a file, and PulseDex gave a reason about a device clock. A sidecar with a header and no row keeps its 0.
