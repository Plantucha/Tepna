---
bump: patch
type: fixed
---

fix(capture-host): two Polar probes name what the device did not say

- `probe_polar_onboard.py` read a cut directory list as a clear flash. The report now publishes
  `truncated_dirs` and `entries_listed`. With no session seen, a cut list or an empty root gives `null`
  for `flash_is_clear` and a blocker with the reason. An empty root can be a new device, so the answer
  is "unknown".
- `probe_verity_offline.py` read an error reply to the status query as "does not record". The answer is
  now `null`, and the report shows the reply.
- `probe_verity_offline.py` took the next frame as the reply to a command. A late status reply could
  stand in for the ack of the STOP, and then the START went out. The probe now compares the opcode, and
  it lists each other frame in `other_replies`.
