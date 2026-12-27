---
bump: patch
type: added
nodes: [OxyDex]
brief: KLIMBAT-STAGERS-2026-12-05-BRIEF.md
---

**A new tool reads how far the OxyDex stage network moves when it scores each night alone.**

- `tools/oxydex-solo-nights-read.mjs` compares each night scored alone with the stored mean of batches.
- It opens no table until a stamped text names the bytes of the tool, the stager and the model file.
- It stops with a named step before the figures when an input or the public figure does not match.
- This change holds the tool only. It holds no result.
