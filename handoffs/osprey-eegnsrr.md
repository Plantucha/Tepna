<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->
# Handoff — the EEGDex EDF ingest on real NSRR PSG EEG channels

**state:** DONE
**unit:** Run `EEGDSP.ingestEDF` over real NSRR PSG EEG channels and decide the ingest against a pre-stated band, pooled figures only.
**bird:** osprey
**branch:** claude/eegnsrr-osp
**worktree:** ../wt-eegnsrr-osp
**doc-search:** EEGDex EDF ingest NSRR PSG EEG channel validation
**stopping-point:** done — `tools/nsrr-eeg-ingest.mjs` + its registry row + `analysis/eeg_ingest_nsrr_shhs1_2026-11-30.json`; the brief's status line records the dataset stop as discharged.
**next-step:** Log the auto-pick finding below as a row in a RESIDUE-only PR, then #10139 HELD-OUT-BAND-CAMPAIGN.
**done-when:** `node tools/nsrr-eeg-ingest.mjs --selftest` is green, `npm run verify:verdict-adoption` is green, and the pool run over all 5,136 SHHS1 records emits a decided `tepna.verdict/1` whose status is not UNKNOWN.

## Open questions

**The finding this unit produced and does NOT fix.** `ingestEDF` takes the FIRST label matching
`EEG_LABEL_RE`, so the EDF header's channel ORDER decides which derivation the node analyses. SHHS1
headers list `EEG(sec)` before `EEG`, so the node read the SECONDARY derivation (C3/A2) on every
record and never the primary. Neither output is wrong — both are central derivations and either
stages — but the choice is accidental rather than declared, and no surface says which one produced a
number. Not fixed here: `EEG_LABEL_RE` lives in `eegdex-dsp.js`, so a fix owes a re-bundle, the
provenance gates and a fixture re-verification, and a code PR carries no RESIDUE row. No RESIDUE-only
PR was in flight at 2026-11-30T01:50Z.

**What this unit does NOT claim.** The STAGER is not validated. A hypnogram scored against the SHHS1
expert labels is a different claim with a different pre-stated band (`nsrr-stage-validate.mjs` holds
the κ ≥ 0.60 one for the ECG stager), and an ingest that was wrong would have made it meaningless. The
annotation XML is not read. The landing tile keeps `EEGDex · soon` and the READMEs keep *planned*; the
decision is in the PR body.

**Then:** #10139 HELD-OUT-BAND-CAMPAIGN (the 500-record slice for the four NSRR scorers; strike
`tch-multinight` and `cpap-oxy-couple`, both stay UNKNOWN), then STRING-MUTANT-REQUIREDNESS beside
`string_only_verdict`. Read `~/Tepna-memory/.junior/osprey-next-units.md` first — a junior
prep note for both units (Kestrel, 2026-11-30). It is a note and not a measurement: hold every number
in it against its source.

**The junior was unusable from this session.** Board #10266 opened the Sonnet-junior trial, and
`herdr agent prompt osprey-sonnet …` was DENIED by this session's permission classifier as
"Unsanctioned Communication". The one job I would have sent was this unit's STE lint, which I then ran
myself. A session that wants the junior needs `Bash(herdr agent prompt:*)` and `Bash(herdr agent
read:*)` allowed first.
