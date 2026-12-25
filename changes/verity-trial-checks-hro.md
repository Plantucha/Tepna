---
bump: patch
type: fixed
brief: none
---

This change repairs four faults of the Verity SDK trial script and one fault of `check.sh`.

- **`apply`** writes the config through a temporary file, so a full disk or a kill leaves the old config whole. A config that is cut after the write gets the old text back. Before, the check raised an error and the cut file stayed.
- **The backup** has the mode of the config. Before, each user of the box could read it.
- **`revert`** refuses when the config holds a change that the trial did not make. Before, it removed that change and said nothing.
- **The warnings** read a stream list with one item on each line. The operator now sees that SDK mode stops `ppi` and `hr`.
- **A `rates` key** of another shape gets its own reason for the refusal.
- **`check.sh`** removes its own result file first, so a run that stops early does not leave an old PASS.
