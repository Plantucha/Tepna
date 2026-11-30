---
bump: patch
type: changed
---

EEGDex now states how it picks the EEG channel it stages, and names every other EEG label in the file.

With no channel named, the ingest takes the first label that matches its EEG pattern, in the EDF header's
own order. The pattern ranks no derivation over another, so on a file with two EEG labels the header order
decides which one stages. On the SHHS1 ingest of 2026-11-30, 5,081 of 5,136 headers carry more than one
matching label (board #10281).

The pick does not change, so no staged number moves. What changes:

- A successful ingest carries `channelRule` (`first-eeg-label-in-header-order`, `first-electrode-in-packing-order`
  on the raw-frame road, or `named`) and `channelCandidates`, every label the rule could have taken. On the
  raw-frame road the candidates are the identified electrodes only; an `unidentified-<i>` channel is not
  known to be EEG.
- The status line and the `Channel` row name the other candidates beside the pick.
- The node-export carries both fields in its `quality` bag. They ride `quality` and not `recording`,
  because `export-schema.js` scrubs `recording` to an allow-list inlined in 11 bundles.

Both EEGDex goldens move by these two fields alone.
