---
bump: patch
type: fixed
brief: none
---

Four capture-host shell scripts pass shellcheck 0.12. In a pipe, grep now reads the whole input, so under pipefail the writer gets no SIGPIPE. The app sync copies with `cp -pR`.
