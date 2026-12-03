---
bump: patch
type: fixed
---

The PR walker now keeps its merged window by merge time, not by creation order (WK-1).

`gh pr list --state merged` sorts by creation. The walker read the 30 newest rows, so a PR that waited in the queue while 30 later PRs merged never reached the closure pass. Its `Residue-fixed:` row then stayed OPEN with no notice. #6443 was one such PR.

The walker now reads 200 rows and keeps the 30 newest by `mergedAt`. A stamp that does not parse sorts after every stamp that parses. `tools/residue-promises.mjs` already judged its window by `mergedAt`, and its self-test now pins the new read.
