---
bump: patch
type: fixed
brief: none
---
`tools/assertion-strength.mjs` counts only model answers as judged (Shrike 2505 A1, A4). The default run asks no model, so it now prints "0 judged" and writes no ledger row. A `--resume --model` run asks again for an old UNJUDGED row. When the model gives no line for an assertion, the tool counts it as NO REPLY and does not record it as SKIP.
