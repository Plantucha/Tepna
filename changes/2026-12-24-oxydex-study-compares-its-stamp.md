---
bump: patch
type: fixed
---

**The OxyDex event study tool compares its stamps with the text.** Before, `tools/oxydex-event-study.mjs` refused only when the pre-statement or one of its two `.tsr` files was absent. A change of the text after the stamp gave no refusal.

The tool now runs `verify` of `tools/pre-statement-stamp.mjs` on the text before it reads a record. That command runs `openssl ts -verify` on each stamp and sends nothing. A FAIL, or a check that cannot run, is a refusal. The tool hash moves, so the study needs a note that names the new hash before its smoke run.
