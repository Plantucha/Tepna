---
bump: patch
type: fixed
---

Three verdict tools now follow the verdict contract (Tern batch 31, F1, F2, F4).

`geometry-scan` and `lomb-share-profile` built a NOT_RUN object with a result. `verdict.js` refuses that
shape. Each tool now gives NOT_RUN a null result.
`geometry-scan` now validates the object before it
prints it. `lomb-share-profile` with an empty corpus now prints a valid object. It printed none before.

`gemini-review` set `truncated` to 0 when the finish reason was absent. It now sets null, because an
absent finish reason does not show that the reply was whole.
