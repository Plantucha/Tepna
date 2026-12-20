---
bump: patch
type: fixed
---

ECGDex no longer counts electrode noise between two on-time beats as a PVC. An electrode step can make the beat detector report a third beat. ECGDex typed that beat as a PVC, and it typed the normal beat after it as a PAC. A strange beat now stays a PVC only in three cases. The next beat comes late, the beat is wide, or the beat beside it repeats its shape.

A beat whose neighbour is too noisy to type is unassessed, and the coverage states the loss. PVC, PAC and ventricular run counts fall on recordings with noise.
