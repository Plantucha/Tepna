---
bump: patch
type: fixed
brief: none
---

Data Unifier and OverDex now write their code identity into each PpgDex and ECGDex measurement block. The identity is the two hashes of the page that did the calculation. Before this change these blocks had no identity, and the reason said "headless source-module run", which was false on a page. The Integrator printed that reason.

A page with no stamp still gives no identity. The reason now says that the caller passed none. No measured value changed.
