# CTH-1: the CPAPDex header and CSV name the recorded span

**Unit.** Tern batch 248 F1 (board #13325). Kestrel assigned it to Lark on board #13329.

**Branch and worktree.** `claude/cth1-lrk` in `/srv/data/wt/wt-cth1-lrk`. Claim `cth1-cpapdex-therapy-hours-label`.

## What changed

- `cpapdex-app.js` has three pure functions: `nightMaskOn`, `nightHoursLine` and `summaryCsvRows`.
- The night header prints `<n> h recorded` and `<n> h mask on`. The mask-on figure is `metrics.usageHours`.
- A night with no mask-on figure prints `mask-on hours not measured` and the reason.
- The CSV column `Therapy h` is now `Recorded h`. Two columns follow it: `Mask-on h` and `Mask-on h absent reason`.
- `CpapApp` exports `nightHoursLine` and `summaryCsvRows`.

## The test reads the source

The test group cuts the block between the two `CTH-1` comment markers out of the app source and evaluates it. Keep the block free of outside names, or the test fails.

## Next step

Read the gate log `/srv/data/wt/logs-lrk/cth1-chain.log`. Then restore the build outputs, commit `provenance/CPAPDex.json` and open the PR.

## Doc-search query

`CTH-1 Tern batch 248 CPAPDex session span recorded span mask-on usageHours column`
