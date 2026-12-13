---
bump: patch
type: fixed
brief: RESIDUE.md
---
A bounded child that exits 0 and prints nothing no longer passes for an answer (Shrike 511). The `boundedChild` record now carries `wrote`, the length of what the child printed. The board-share tool reads a silent doc-search as an unreadable query, never as zero hits. The qwen-agent and dsp-review-qwen tools report it as a tool error or as absent context. A child that another signal reaps, such as the OOM killer's SIGKILL, no longer reads as a timeout. A Buffer capture now survives as `partial`.
