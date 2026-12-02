---
bump: patch
type: fixed
---

EEGDex now keeps two status lines that a later write erased (Tern batch 65 A4, A5).

A drop of several files ignores all but the first. The final status line now carries the count and the names of the ignored files, on success, on a refusal and on a failed read. A dropped model file now writes its reason after the re-score, so a refused model no longer loses its reason to the render.
