---
bump: minor
type: fixed
brief: none
---
HRVDex no longer reads the readiness score of another node. The owner removed that score from the nodes. An old export can still hold it, and a stored row can hold it from an earlier import. HRVDex refuses both, and the row keeps its measured values. The HRV Score of a Welltory file does not change.

PulseDex can add its own row to a Welltory log. An older PulseDex also wrote its own score and stress in that row, and HRVDex read them as vendor values. HRVDex now names PulseDex as the source of that row and refuses the score, the stress and the other vendor columns. The vendor rows of the same file keep theirs. A new import of the log also corrects a PulseDex row that HRVDex stored before.

The cross-night change of the HRV Score reads vendor rows only. The export counts the scores that it left out, in `importScoresExcluded`. The count holds the scores that the parser, the store and the import of an export refused.

The hero card, the sidebar, the tiles and the trend now name the Welltory file as the source of the score. The notes for HRV Score, Stress, Energy and Coherence said that HRVDex computes them. It reads them, and the notes, the guide and the wiring page now say so. The evidence grades do not change. The export now gives these scores the tier of the registry, `experimental`. It said `heuristic` before.
