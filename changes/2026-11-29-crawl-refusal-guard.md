---
bump: patch
type: fixed
brief: none
---

`tools/mutation-crawl.mjs` read the survivor list's length off a sweep record that carried no such
list. `mutate.mjs` answers a file whose own clean baseline fails with a row that carries `error` and
`baselineRefused` and no counters, and it exits 0 on purpose, so the record parses and only the
fields are absent. The first refusing file therefore did not cost one file; it ended the whole crawl.

Measured 2026-11-29: `tepna-nightly-triage.service` ran from 09:33:39 EST, refused on
`ppgdex-dsp.js`, and ended `ExecMainStatus=1` at 10:42:55 EST with a `TypeError` at
`tools/mutation-crawl.mjs:1746`. The run named **32** targets and skipped none. It measured 5,
refused on the 6th, and never reached the remaining **26**.

A refusal is now recorded as a refusal: `complete: false`, `unmeasured: true`, the reason and the red
group names. `statusReport` already excludes that shape from the totals, and the planner already
re-sweeps it. It is never recorded as `survivors: 0`, which reads as a measured file with nothing
left to kill.
