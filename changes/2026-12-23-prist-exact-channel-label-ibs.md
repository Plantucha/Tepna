---
bump: patch
type: fixed
---
The scoring tool of the spindle study Prist takes the channel by its whole label. The stamped text names C3-A1 for excerpts 1 and 3, and CZ-A1 for the other six. Before, the tool looked for the site inside the label. Five excerpts also hold a signal CZ2-A1, so the tool found two labels and refused to run. No exact label, or two of them, is still a refusal.

The self-test of the tool no longer stops each edit of `eegdex-dsp.js`. It accepts the stamped digest, or the refusal of a moved digest. The refusal at run time did not change.
