---
bump: patch
type: fixed
nodes: [suite]
---

The CSV of the rMSSD equivalence page now names the made-up patient of each window (its seed) and the reason when PulseDex gave no rMSSD. Before, a row had neither, so a refused window could not be traced. An absent value is still an empty cell, and a measured 0 still prints as 0.

The two charts of the page stop at 160 ms. Before, a window above 160 ms was drawn on the edge and looked the same as a window of 160 ms. Now a point off the axis is an open square, and the chart counts these points. In the Bland-Altman charts, a difference outside the drawn span is marked in the same way.
