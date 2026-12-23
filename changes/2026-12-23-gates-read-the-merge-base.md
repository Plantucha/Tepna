---
bump: patch
type: fixed
brief: none
---

Seven gate modes that take a base ref now read the old side at the merge base, not at the tip of that ref. Before, each entry that main removed after the branch point read as an addition of the branch, and the gate failed a branch that did not touch it. The modes are the `--base` runs of `bus-conf-provenance`, `paper-claim-markers`, `paper-reference-use`, `brief-header-claims` and `brief-verified-by`, and both modes of `residue-cite-drift`. If git finds no merge base, the gate says that it could not judge. `bus-conf-provenance` and `paper-reference-use` then exit 2, where they exited 0 before. The new library `tools/merge-base.mjs` holds the one lookup.
