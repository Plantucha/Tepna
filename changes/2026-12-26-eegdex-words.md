---
bump: minor
type: fixed
nodes: [EEGDex]
brief: none
---

EEGDex reads four more common channel labels, and its page says why a result is absent.

- **Labels:** a file whose only EEG labels are `EEG1`, `EEG2`, `EEG_1` or `T3-A2` now opens. Before, the node refused it with `no-eeg-channel`. The list of electrodes now holds T3 to T8, P7 and P8. A label with the word `EEG` goes first, also when a number follows the word. After that, the first electrode name in header order wins. Thus a file with a temporal electrode before `C3` now gives the temporal channel. The page names the channel and the others.
- **Spindle minutes:** the page prints the measured minutes. The rate divides by the same minutes. Before, it printed the longer span of the epochs. An export that holds no measured minutes gives the span and says so.
- **No search:** a night with no spindle search gives the reason. Before, it gave a count of 0 detections.
- **Unknown stage:** a detection in a stage that the page does not know draws in the grey of absence. Before, it had the wake colour.
- **Reasons:** spindle, slow-wave and band results give a sentence and not a raw key. The absent rate of one stage and the hover of an unscored run also give the reason.
- **Short tail:** a tail under 0.1 s prints with three decimals. Before, a tail of 0.03 s printed as 0.0 s.
- **Texts:** the manifest and the grade lists of the wiring page describe the node as it is now. The text for a browser with no script does the same.
