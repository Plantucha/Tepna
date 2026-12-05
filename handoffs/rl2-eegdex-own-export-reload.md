# RL-2 — EEGDex and MotionDex re-load their own export

- Unit: residue row `2026-12-05-two-nodes-promise-a-lossless-re-load-they-never-built`. Kestrel lifted the deferral on the board (#13238): EEGDex first, MotionDex after the XT-1 parser PR merged.
- EEGDex leg: MERGED as #7190.
- MotionDex leg: branch `claude/rl2m-rok`, worktree `/srv/data/wt/wt-rl2m-rok`, owner Rook. Its PR carries `Residue-fixed:` with the row key.

## What the MotionDex leg holds

- `motiondex-dsp.js`: `MOTIONDSP.loadOwnExport` and `MOTIONDSP.reviewSummary`, beside the export builder. The pattern is `cpapdex-fusion.js cpapLoadOwnExport`, as the EEGDex leg copied it. The loader refuses a JSON that is no node-export, a foreign node and a file with no session. It reads a single envelope and the multi-session wrapper. It computes nothing and stamps nothing.
- `motiondex-render.js`: `MOTIONUI.renderReview` draws the stored session with the live builders. Six figures did not leave the node, and each reads "not in this export". The banner is built with `textContent`.
- `motiondex-app.js`: a dropped `.json` goes to the loader. A recording in the same drop wins. `MotionDex.src.html` accepts `.json`.
- `tests/dex-tests.js`: group `MotionDex RL-2`, 47 assertions, with the round trip over the demo input.

## Known limits

- A multi-session file shows the latest dated session only. The banner states the session count.
- The export does not carry the refusal reason of a refused block, so that block reads absent in review.

## Next step

1. After the PR merges: `wt-done`, release the claim on the row, fast-forward main.
2. The Glossary prose belongs to unit SR-1.

## Open question

- None.

Doc-search query that found the prior work: `MotionDex re-load its own node-export review mode self-ingest`.
