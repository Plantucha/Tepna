---
bump: patch
type: changed
---

Queue probe 2, no user change. This changeset belongs to a test PR that must not merge (board #26719, #26720).

A new suite group fails in each Mergify batch that holds it, because it reads the head ref of the run and no title. Each other run passes it. The group also tests the match on 12 made-up events.
