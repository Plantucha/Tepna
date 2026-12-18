<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Note 1 to the result of the night summary study (Chrupat)

- **Result:** `pre-statements/2026-12-18-eeg-night-summary-study.result.md`, stamped 2026-12-18 18:51 GMT.
- **Written:** 2026-12-18, after the result. The result text does not change.

## What changes

Proposal 3 of the result puts two OPEN rows in `briefs/RESIDUE.md` in the pull request of the study. That cannot occur. A pull request with code does not change the residue ledger.

Thus the two rows go in a pull request of their own, on the branch `claude/residue-studies-fnc`. The keys stay the same:

- `2026-12-18-eegdex-msl-nights-mostly-unscored`
- `2026-12-18-eegdex-day-long-record-read-as-one-night`

The defect cell and the evidence cell of each row do not change. The source cell names the pull request of the study, `#8172`, because `main` does not hold the scoring tool yet.

## What does not change

The read, the tables, the status and the other four proposals do not change.
