---
bump: patch
type: fixed
---

**The seal audit, the two seal readers and the sealer close four gaps.**

- The audit refuses a seal whose file name is not the box and night in its header. Before, a copy of one night under the name of another passed as verified. The new refusal kind is `name`.
- `unseal.py` and `tools/verify-seals.mjs` refuse bytes after the payload as `payload`. The signature does not hold those bytes.
- A night that holds fewer captured files or bytes than its seal keeps the complete seal. The verdict is UNKNOWN with the two counts. Only an operator seals a smaller night again.
- The parent removes the temp files of a seal child that it killed or that failed. It also removes the temp files of this box before each new child.
