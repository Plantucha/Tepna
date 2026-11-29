---
bump: patch
type: fixed
nodes: [suite]
brief: none
---

Every data-absence refusal in `tools/mutation-ai-probe.mjs` left with exit 0. The refusal said so in prose, and `log` returns a boolean, so `main()` resolved and node reported success. The overnight driver then read a file the probe never opened as a file that probed cleanly. The drafter consumed whatever stale journal that file still held.

An absent crawl result, an absent source and an absent journal now leave with `EXIT_UNEXAMINED`, which both halves of the driver already understand. An absent `--file` leaves with 64, because an operator error is not an unexamined file. A journal the probe READ that carries no callable survivor leaves with a new code 7. That file is honest residue, so the draft stage still runs over it.

Nine selftests spawn the real tool in an empty scratch directory and read the code each refusal carries. `tools/ai-probe-overnight.sh` accepts code 7 as a per-file verdict. Its skip message no longer blames the canary for an absence the canary never saw.
