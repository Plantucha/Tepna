---
bump: patch
type: fixed
---

Each provenance input now says why its digest is null (Tern batch 85 PV-2).

`noteInput` writes `not-hashed` when it gets no content. A digest still in flight reads `pending`, and `stamp()` returns copies. An empty build source gives a null `buildHash`. A File the app builds writes `origin: generated` and no mtime. PpgDex passes that mark.
