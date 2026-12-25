---
bump: patch
type: fixed
---

fix(capture-host): a restart in therapy keeps the manual stop and the count of failed starts

The auto-start loop gives a session that it saw first the time of its own tick as the key. After a
daemon restart, the boot code asks for the record with the journal stamp of the first Therapy row.
`_cpap_autostart_load` compared the two numbers for equality, so the record of a live session never
matched. The manual stop of the operator and the count of failed starts were lost, and the stream
started again in the same therapy session.

The record now matches when its key is at the onset or after it, and not more than
`_AUTOSTART_KEY_SLACK_MS` (2 minutes) after it. This is the rule that `_autostart_record_in_night`
already uses, with one more condition: a key before the onset is an earlier run and does not match.
A record with the exact key matches as before.

Found by read 55 (board #24739, item S1). Tern ruled FIX in #24767.
