---
bump: patch
type: fixed
---

**A self test that runs `git init` now drops the git variables of its caller.** Before, a caller that exported `GIT_DIR` gave the self test its own repository. The test then wrote its commits, refs and settings there. In a made-up repository, 24 of 28 self tests did this, and five of them ended with exit 0.

`tools/git-env.mjs` holds the one helper. It reads the names from `git rev-parse --local-env-vars`. The shell tests and the capture-host tests use the same command. The new gate `verify:git-env-selftests` reads each script that runs `git init`, and refuses a test that does not drop the variables.
