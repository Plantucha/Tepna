---
bump: patch
type: fixed
brief: none
---

Keep 27 counts and reasons of the `recording` block in a scrubbed export. The envelope and each element keep them, and an element also keeps `measurementReason`. Each new key has a guard on the shape of its value. The scrub drops and names a value of another shape. A new test group runs each export builder on made-up input. It fails when the scrub drops a `recording` key that no list declares.
