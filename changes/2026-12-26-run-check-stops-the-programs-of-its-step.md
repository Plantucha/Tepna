---
bump: patch
type: fixed
---

`npm run check` no longer leaves the programs of a step behind. A stopped runner could not stop its step, because the call that waits for a step blocks every signal handler. A new small program, `tools/run-step.mjs`, now runs each step in a separate process group. It stops that group when the step ends, and also when the runner ends for any reason. A program that ignores the first signal gets SIGKILL after 3 seconds.
