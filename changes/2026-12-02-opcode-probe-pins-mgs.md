---
bump: patch
type: fixed
---

The two opcode probes now have tests for their exit code, argparse surface and report keys (Tern batch 34, rows 10-21).

The MUT sweep left 225 survivors in `probe_oxyii_opcodes.py` and `probe_pmd_opcodes.py`. The new tests pin the exit code of an aborted sweep, the range parsers, the notify characteristic, the power-cycle call and the report keys. Each pinned row has one hand plant that turns the tests red.

`--max-ops 0` on the OxyII probe planned all 248 opcodes, because `0` read as no limit. It now plans none.
