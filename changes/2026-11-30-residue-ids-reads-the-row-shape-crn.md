---
bump: patch
type: fixed
---

Make `tools/residue-ids.mjs` refuse a malformed residue row.
The gate read a row's identity and state, and never its shape. The only shape
reader was check8b's `residueRows`, a closure inside the Docs-ledger group of
`tests/dex-tests.js`. Measured on origin/main 214012932 with two planted rows
(one with 5 cells, one with the state `closed-ish`): `residue-ids.mjs` printed
`ok — 2 row(s) added` and exited 0, `residue-cite-drift.mjs` exited 0, and
check8b red both (board #10419).

The parser moved unchanged to `residue-ids.mjs` as `rowShape`, on the file's
own cell scanner. The suite now calls it through `env.ResidueIds`, so the
gate and check8b read one definition. A row that check8b refuses now reds
`residue-ids.mjs` too.
