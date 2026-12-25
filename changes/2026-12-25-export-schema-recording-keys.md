---
bump: patch
type: fixed
brief: none
---

Keep 27 counts and reasons of the `recording` block in a scrubbed export, in the envelope and in each element, and keep `measurementReason` in an element. Each new key has a guard on the shape of its value, and the scrub drops and names a value of another shape. A new test group runs each export builder on made-up input and fails when the scrub drops a `recording` key that no list declares.
