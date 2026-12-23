---
bump: patch
type: fixed
brief: none
---
HRVDex no longer reads the readiness score of another node. The owner removed that score from the nodes. An old export can still hold it, and a stored row can hold it from an earlier import. HRVDex refuses both, and the row keeps its measured values. The HRV Score of a Welltory file does not change.

The cross-night change of the HRV Score reads vendor rows only. The export counts the scores that it left out, in `importScoresExcluded`.

The hero card, the sidebar, the tiles and the trend now name the Welltory file as the source of the score. The notes for HRV Score, Stress and Energy said that HRVDex computes them. It reads them, and the notes and the guide now say so. The evidence grades do not change.
