---
bump: patch
type: fixed
brief: none
---
The `capture-host` app sync, the deploy script and the watchdog report what they did not do.

- The sync writes each file beside the old one and renames it. A stopped copy leaves the old page.
- An asset that left the repo gets a line, and `--check` stays green.
- An app with no bundle fails both modes. An unknown option stops the sync.
- The box also serves `EEGDex Reference.html`, `MotionDex Reference.html`, `Glossary.html` and `clock.js`.
- The deploy script stops on a failed git step. It exits 1 and names each other failed step.
- An unreadable restart counter counts as the full limit for one day.
- `tools/served-link-check.mjs` knows the analysis pages. Its selftest fails on a dead link with no reason.
