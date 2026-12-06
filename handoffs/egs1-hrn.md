# EGS-1 — four stager and morphology reports (Heron)

**state:** RUNNING
**unit:** Fix the verified arms of Shrike reports 342, 365, 373 and 375, in two halves.
**bird:** heron
**branch:** claude/egs1-hrn
**worktree:** /srv/data/wt/wt-egs1-hrn
**doc-search:** stager epoch publishes measured count beside stage posterior absence policy
**stopping-point:** Half A commits in this worktree. Half B has no worktree yet.
**next-step:** Open the half-A PR once PR #7284 merges, then cut the half-B worktree.
**done-when:** Both PRs merge, and `briefs/RESIDUE.md` holds a row for every arm neither PR fixes.

## The split

Board #13591 splits the unit. Half A takes reports 342 and 365, the two stager network paths.
Half B takes 373 and 375, the PpgDex morphology road and the EEGDex net evaluator.

## Half A, built and gated

Each epoch record of both stagers carries `nMeasured` and `nInputs`. Each night answer names the
ruled family in `ruledPrefix`, `ruledInputs`, `spanSec` and `presenceScope`. OxyDex adds
`measuredByBlock` per epoch and `blockInputs` per night. `netOpen` refuses a night by name when the
policy weighs a column family the layout does not produce. `stageNight` walks
`OXY_STAGE_POLICY.night` in order, so a night with no SpO2 block takes no stage minutes.

Gates: ECGDex 78 ok, OxyDex 125 ok, lint 0, typecheck 0, `verify-fixtures` green at 4 re-stamped.

## Half B, sized and not built

- 373 `perfusionIndex` divides by `bp.length` with no finite guard, while `perWindowMorph` guards.
- 373 `medianPulse` reads `amp = pkV - footV || 1`, and `notch` falls to `false` with no reason.
- 373 `applyNorms` persists a population norm, and the legacy path clamps `ppgElev` to 0.
- 375 `_check` never reads `needs_whole_night`, so a net file that omits it stages a short import.
  Fix shape: export `readsWholeNight(model)` and derive it from the reverse tensors.

## Open questions

Four residue rows wait on one RESIDUE-only PR: the ESF-1 re-fit, ECR-1 item A3, 365 A2 and the
`nEpochs < 1` length gate of both stagers.
