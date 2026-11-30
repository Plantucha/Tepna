---
bump: minor
type: added
brief: EEGDEX-BUILD-BRIEF.md
---

`tools/nsrr-eeg-ingest.mjs` — a declared pool scorer that runs `EEGDSP.ingestEDF` over real NSRR PSG EEG channels. The EEGDex EDF ingest was built, bundled and provenance-gated against a seeded synthetic night. No real recording had reached it. The owner chose the dataset on 2026-11-29, which discharges the brief's standing dataset stop.

The statistic is an EXACTNESS share, and not a count of successes. `ok: true` on its own would accept a de-interleave that dropped the last record of every signal. A record counts on four conditions together:

- `ok` is true;
- `fs` is finite and over zero;
- the sample count equals `recordsRead * fs * recDurSec`, which the scorer reads from header fields the ingest does not return;
- the header stamp parsed.

The band is pre-stated from the ingest's own written contract. That contract allows an exact read or a named refusal, and nothing else. A share at or over 99.5 % passes. A share under it fails and names the dominant shortfall bucket. Any record that THREW fails, whatever the share. `nsrr-score-pool.mjs` emits the verdict and publishes the record population.

`--pooled` reduces the pool's per-record rows to the one committed artifact. It is a pure function. A selftest plants a record id in every row and proves that none survives the reduction. The owner's NSRR ruling is that no per-night value reaches the repository.
