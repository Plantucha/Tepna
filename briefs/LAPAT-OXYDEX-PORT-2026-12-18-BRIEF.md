<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

**Status:** DONE — 2026-12-19 (PR #8188 merged as `61dc1e663`. Finch approved it, board #17306. Kestrel ran the fixture check after the merge and it passed, board #17323) · **Created:** 2026-12-18

VERIFIED-BY tests/dex-tests.js#OxyDex ODI-3 family inherits the artifact self-gate (DEEP-AUDIT FINDING 1)

# Lapat's apnoea estimate as a new OxyDex export field

**Owner decision, 2026-12-17:** bring the published Lapat estimate into Tepna. Kestrel posted the plan as
decision #17005 (CLAUDE.md §7). The owner said "do it" for this brief on 2026-12-18.

**Source:** Lapat 0.2.1, DOI 10.5281/zenodo.25362340 (concept 10.5281/zenodo.25344371), public repository
`Plantucha/lapat`, tag `v0.2.1`. Code under Apache-2.0, formula files under CC BY 4.0.

## 1 · What changes from decision #17005

Decision #17005 said "port the Lapat dip detector". A read of the release changes that step:

- Lapat's `apnoea/estimator/est.py` is itself a Python port OF OxyDex: `computeCeilingBaselineArr`,
  `detectDesatEvents`, `selfGateDesat`, `detectODI` and the first estimate of `computeAHIestimates`.
- Lapat's equality run (`apnoea/estimator/est_eq.py`, `est_ref.mjs`) ran the shipped JS primitives beside the
  Python port. The log reads `443 of 443 series equal`, with `fields that differ: none`.
- That run pinned `oxydex-dsp.js` at SHA-256 `e46623f7…`. On `origin/main` at `31370a0a2` the file hashes
  `15003a74…`. The file moved after the pin, so the equality is a past fact, not a current one.

So nobody ports a detector. OxyDex already holds it. The work is one term, one formula and one
parity test against the CURRENT file.

## 2 · The estimate (arm A2a)

| part | definition |
|---|---|
| term `odi3u_rate` | count of ALL 3 % events (no artifact gate) from `detectDesatEvents` with `dropPct 3`, `exitPct 3` and the p90 ceiling baseline, per hour of MEASURED seconds, `toFixed(1)` |
| absence | `null` when fewer than 60 measured seconds (`ODI_MIN_MEASURED`), as `detectODI` does |
| formula | `max(0, expm1(c0 + c1 · log1p(odi3u_rate)))` |
| constants | `c0`, `c1` read from `apnoea/objects/A2a.json` (the `coef_hex` pair, exact doubles). The object hash is `66af900b…` |

The formula consumes the UNGATED count. The gated `odi3` that OxyDex exports today is a different number. A
port onto the gated count gives a different rate on the same night, and the published coefficients do not
apply to it.

## 3 · Acceptance

- [x] **Field.** `oxydex-dsp.js` exports a new field `ahiLapatA2a` beside `ahiODI4` in `ahiEst`. It is
      `null` when the term is `null`, with the reason `odi3-absent`.
- [x] **Term.** The ungated 3 % count comes from the ONE shared detector. No second detector enters OxyDex.
- [x] **Constants.** Magpie copies the two constants from `coef_hex` as hex float literals, with the object hash
      and the DOI in the comment above them.
- [x] **Parity test.** Finch supplies made-up SpO₂ and pulse series with the expected `odi3u_rate` and the
      expected estimate from `est.py`. A test in `tests/dex-tests.js` asserts both values. No recording data
      enters the repo.
  **Note, 2026-12-18:** JavaScript has no hex float literal. The coefficients enter as the decimal pair of
  `coef` in the same object, and the test asserts that the pair gives the same doubles as `coef_hex`.
- [x] **Re-pin.** Finch runs Lapat's equality check against the current `oxydex-dsp.js` and reports the
      result. A difference stops the build until Finch and Magpie name its cause.
- [x] **Registry and badge.** `oxydex-registry.js` gets an entry with its evidence tier and the Lapat DOI. The
      card and the export carry `MetricRegistry.badge()`. The tier is the registry's call, not this brief's.
- [x] **Old field.** `ahiODI4` stays for one release. Its registry entry names `ahiLapatA2a` as its successor.
- [x] **Citation.** The Lapat DOI enters the citation ledger (skill `cite-literature`).
- [x] **Constant comparison.** Before the release, Kestrel compares the Lapat constants with Tepna's ODI-4
      refit (`oxydex-dsp.js`, the comment beside `computeAHIestimates`), as rule 8.8 of the Lapat study text
      requires. The two never go out in conflict.
  **Note, 2026-12-18 (Kestrel, board #17253):** the two estimates do not show side by side. The night chip, the
  summary, the report line and the guide read `ahiLapatA2a`. `ahiODI4` stays in the export only.
- [x] **Gates.** One bundle rebuilds (`OxyDex.html`). Run the re-bundle checklist, then `verify-fixtures.mjs`.

## 4 · Roles

| role | session |
|---|---|
| codes the field, the registry entry and the test | Magpie |
| supplies the known answers, runs the re-pin, reviews the PR | Finch |
| compares the constants, runs `verify-fixtures.mjs` | Kestrel |

## 5 · Out of scope

- No change to `ahiODI4` or `ahiKulkas` values in this release.
- No other Lapat arm. A2a is the arm the Lapat paper recommends.
- No recording, no per-recording row and no lab path enters the repo.
