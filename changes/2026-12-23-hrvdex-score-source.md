---
bump: minor
type: fixed
brief: none
---
HRVDex no longer reads the readiness score of another node. The owner removed that score from the nodes. An old export can still hold it, and a stored row can hold it from an earlier import. HRVDex refuses both, and the row keeps its measured values. The HRV Score of a Welltory file does not change.

PulseDex can add its own row to a Welltory log. HRVDex read that row as a vendor row. It now names PulseDex as the source of that row and refuses the score, the stress and the other vendor columns. The vendor rows of the same file keep theirs. A new import of the log also corrects a PulseDex row that HRVDex stored before.

The cross-night change of the HRV Score reads vendor rows only. The export counts the scores that it left out, in `importScoresExcluded`.

The hero card, the sidebar, the tiles and the trend now name the Welltory file as the source of the score. The notes for HRV Score, Stress and Energy said that HRVDex computes them. It reads them, and the notes and the guide now say so. The evidence grades do not change.

The HRVDex registry gives one good direction to LF/HF, SVI, Spec.Asym and LFnu. The four are functions of one ratio, and they disagreed. No page reads that field for them today, so no colour changes.
