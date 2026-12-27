---
bump: patch
type: fixed
---

capture-host: the stop of the daemon now waits for a runner that a Remember or a Forget cancelled.

- Before, the stop did not wait for the close of such a runner, so the close could be cut.
- The wait has the same limit as for every other task, and the journal names a runner that passes it.
