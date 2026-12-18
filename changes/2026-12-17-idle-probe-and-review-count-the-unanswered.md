---
bump: patch
type: fixed
brief: none
---

Two unattended tools now report what their model did not answer.

`tools/ai-probe-overnight.sh` printed `CONVERGED` for a pass in which the probe refused every file. It
now prints that word only for a file that the probe examined. A probe that fails makes the night exit 1,
and a file that its own time cap cuts makes the night exit 4. The driver counts the journals in the
directory where the probe writes them.

`tools/dsp-review-qwen.mjs` stored a failed request as a finished review, so no later run asked again.
It now asks again. Each file line gives the functions with no answer and the code lines that no prompt
held. The report reads the journals that have a `--tag`. The run exits 2 when a target is absent, gives
no function, or gets no answer.
