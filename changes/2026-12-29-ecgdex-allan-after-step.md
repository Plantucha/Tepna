---
bump: patch
type: fixed
apps: [ECGDex]
brief: none
---

When the recorder clock stepped in a recording, the Sensor Clock page of ECGDex draws no Allan curve and prints no slope. It gives the size of the step. Before, the curve showed the step, and a reader could take it for the sensor clock. A recording that is only too short keeps its curve. The export did not change. In the list of events, a heart-rate surge has the surge color of the other pages, and not the color of a warning.
