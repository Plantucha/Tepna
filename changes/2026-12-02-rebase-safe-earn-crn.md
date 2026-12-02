---
bump: minor
type: added
brief: none
---

`tools/rebase-safe.mjs --earn` lets the PR walker finish two kinds of rebase. One stops today on a corpus fixture. The other leaves stale verification stamps.

- Under `--earn`, a corpus-backed fixture counts as generated when the corpus on this host holds each declared input. The recipe or the fixture ledger declares the inputs. The node's own recipe then restores the fixture's bytes. An undeclared input or an absent input still stops the rebase, with the name of the input.
- After the rebuild, `--earn` runs `tools/verify-fixtures.mjs` when any stamp is stale. A red run stops with one ✕ line, and the walker does not push. verify-fixtures stays the only writer of `verifiedUnder`.
- `tools/pr-walker.mjs` passes `--earn` and reads the same generated set when it commits the rebuild. It rebases at most one PR per pass. One earn can run the full suite, and the unit has a 20 min timeout.
- A conflict in a `provenance/<App>.json` ledger still resolves to the base copy. The resolve now keeps each record that the branch added for a fixture file in the tree. The owning recipe then re-records that fixture. Before, the record was lost and browser-gates went red (Wren #11126, #6546).

Without `--earn`, rebase-safe behaves as before.
