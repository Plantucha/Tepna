---
bump: patch
type: changed
---

Tests only. The `--selftest` of `tools/ppi-jitter-vs-ecg.mjs` now pins the refusals and bounds of `tools/ppi-match.mjs` (Tern batch 19, unit A, A1 to A6).

- The match tolerance.
- The minimum envelope population.
- The dropout ceiling on an interval.
- The vertex clamp in both parabola fits.
- The absence guard of `rateAgreement`.
- The consecutive-beat rule of `ppiJitterMs`.

Each new assertion fails against its hand-planted mutant. The selftest also prints an assertion count, so `selftest-all.mjs` can read a total from it (A7).
