---
bump: patch
type: fixed
brief: none
---

Give the seam count as unknown when PpgDex or PulseDex cannot read the seam sidecar. The reason is `seam-sidecar-unreadable`. Such a file has no parameter line, no column header, no final line and no data row. Before, PpgDex gave 0 seams, and PulseDex gave a reason about a device clock. A sidecar with a header and no row keeps its 0.
