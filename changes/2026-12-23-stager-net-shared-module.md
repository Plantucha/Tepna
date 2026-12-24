---
bump: patch
type: changed
---

The two stagers share one copy of the model-file parse and of the input tensor. `parseStageNet` and `tensoriseByNames` now live in `tools/seqnet-infer.mjs`, which both stagers already import. Each stager keeps `parseNet` with its own epoch width. No stage changes: the stager tests and the network parity test pass unchanged. One OxyDex message now says "the model file expects", as ECGDex says.
