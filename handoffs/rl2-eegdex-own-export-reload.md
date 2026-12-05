# RL-2 — EEGDex and MotionDex re-load their own export

- Unit: residue row `2026-12-05-two-nodes-promise-a-lossless-re-load-they-never-built`. Kestrel lifted the deferral on the board (#13238): EEGDex first, MotionDex after the XT-1 parser PR merges.
- Branch `claude/rl2-rok`, worktree `/srv/data/wt/wt-rl2-rok`, owner Rook.
- State: EEGDex leg BUILT. The PR for this leg does not close the row, because MotionDex still has no re-load path.

## What the EEGDex leg holds

- `eegdex-dsp.js`: `EEGDSP.loadOwnExport` and `EEGDSP.reviewSummary`. The pattern is `cpapdex-fusion.js cpapLoadOwnExport`. The loader refuses a JSON that is no node-export, a foreign node and an envelope with no night. It computes nothing and stamps nothing.
- `eegdex-render.js`: `EEGUI.renderReview` draws the stored night with the live builders. It greys five figures, one for each input the export lacks. A clear removes the banner.
- `eegdex-app.js`: a dropped `.json` whose `schema.name` is `ganglior.node-export` goes to the loader. A recording in the same drop wins.
- `tests/dex-tests.js`: group `EEGDex RL-2`, 33 assertions, with the round trip over the synthetic night.

## Next step

1. MotionDex leg, in a new worktree from `origin/main`, after the XT-1 PR merges. Copy this leg: `MOTIONDSP` loader beside its export builder, a review in `motiondex-render.js`, the drop route in `motiondex-app.js`.
2. That PR carries `Residue-fixed:` with the row key.
3. The Glossary prose belongs to unit SR-1.

## Open question

- None.

Doc-search query that found the prior work: `self-ingest reviewMode re-load node export review mode`.
