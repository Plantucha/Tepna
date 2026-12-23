---
bump: patch
type: fixed
---
The loss audit reads the journal on the capture axis when the clock changes in a session. Before, a gap after the change looked for its cause one hour away. The audit then named no cause, or the cause of a different event. The first gap after a restart is now measured on one axis also. The start and the end of the shift come from the clock log of the night.
