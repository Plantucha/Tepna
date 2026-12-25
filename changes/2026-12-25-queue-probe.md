---
bump: patch
type: changed
---

Queue probe, no user change. This changeset belongs to a test PR that never merges (board #25696, Tern #25706).

A new suite group fails in one place only: a Mergify batch whose title says that it checks the probe PR. Every other run passes it. The group also tests the title match on made-up events, one for each title shape that Mergify wrote on 24 and 25 December.
