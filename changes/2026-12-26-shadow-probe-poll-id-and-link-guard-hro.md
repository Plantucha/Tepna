---
bump: patch
type: fixed
brief: none
---

Repair three faults of the AS11 shadow probe and one of the shared probe labels.

- `probe_as11_shadow`: a timeout of the link read is one empty poll, and the run continues.
- `probe_as11_shadow`: each poll sends its own request id, so a late reply answers no later poll.
- `probe_as11_shadow`: `main` calls `require_free_link` before it reads the credentials and before it connects.
- `probe_box`: `label` removes a serial number in lower case also.
