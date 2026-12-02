---
bump: patch
type: fixed
brief: none
---

The `tools/shellcheck-gate.mjs` selftest row "falls through to PATH" asserted a string. In a shell without shellcheck on PATH, `resolveShellcheck` returns null, which is the documented absent arm (NOT_RUN). Thus the row failed on any host without the binary, and CI passed only because its runner has shellcheck.

The row now accepts a non-empty string or null. A new row gives an empty PATH and requires null. To make that row possible in process, `resolveShellcheck` now gives its `env` argument to the `command -v` child. The default is still `process.env`, so each caller gets the same result as before.
