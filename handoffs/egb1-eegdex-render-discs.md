# EGB-1 — EEGDex rows, tallies and bars carry a disc

- **Unit:** Tern batch 225, findings F1 to F4 (board #13083, Kestrel decision #13085).
- **Branch and worktree:** `claude/egb1-lrk`, `/srv/data/wt/wt-egb1-lrk`. Claim: board #13252.
- **State:** the edit is done in the manifest, the generated registry and reference, `eegdex-render.js` and `tests/dex-tests.js`.
- **Stopping point:** read the PR for the gate result and the hash values.
- **Next step:** read the CI result on the PR. If the PR reads DIRTY, merge `origin/main` and build. Then run `node tools/regen-eegdex-goldens.mjs` and `node tools/verify-fixtures.mjs`, and push one time.
- **After the merge:** remove the `node_modules` link. Then run `node tools/wt-done.mjs /srv/data/wt/wt-egb1-lrk` from `~/Tepna`.
- **Open question:** none.
- **Blockers:** none.
- **Search:** `node tools/doc-search.mjs --read "EGB-1 eegdex render evidence discs"`.
