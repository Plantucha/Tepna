# GB-1 — each GlucoDex chart series carries its own disc

- **Unit:** Tern batch 211, findings S1 to S5 (board #12985). Five GlucoDex charts drew series with no disc under a title disc that named another metric.
- **Branch and worktree:** `claude/gb1-lrk`, `/srv/data/wt/wt-gb1-lrk`. Claim: board #13219. Decision: board #13220.
- **State:** the edit is done in `glucodex-render.js`, `glucodex-app.js` and `tests/dex-tests.js`. The test group `Tern batch 211 · GB-1 — each GlucoDex chart series carries its own disc` passes.
- **Stopping point:** read the PR for the gate result and the hash values.
- **Next step:** read the CI result on the PR. If the PR reads DIRTY, merge `origin/main` and build. Then run `node tools/regen-glucodex-goldens.mjs` and `node tools/verify-fixtures.mjs`, and push one time. After the merge, remove the `node_modules` link and run `node tools/wt-done.mjs /srv/data/wt/wt-gb1-lrk` from `~/Tepna`.
- **Open question:** a raw reading and a percentile have no registry entry. Their discs use a `measured` literal with a cite in the render file. Registry entries are a possible second unit. That unit moves `computeHash`.
- **Blockers:** none.
- **Search:** `node tools/doc-search.mjs --read "GB-1 glucodex render app findings"`.
