---
bump: patch
type: fixed
brief: none
---

`tools/regen-goldens.mjs --all` now runs the EEGDex recipe. Before this change, the `NODES` table did not name `regen-eegdex-goldens.mjs`, so `--all` regenerated nine nodes and left the EEGDex fixtures stale.

A new selftest leg reads every `regen-<node>-goldens.mjs` file in `tools/` and requires each one in `NODES`. A recipe that a later change adds without a `NODES` row now makes the selftest fail.

Fleet-Session: Crane
