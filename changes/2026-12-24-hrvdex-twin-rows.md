---
bump: patch
type: fixed
---
HRVDex needs three equal measured values before it reads a PulseDex row and a vendor row as one measurement. Before, a vendor row with only its minute and its rMSSD lost its score to the PulseDex row. A pair with no rMSSD but three other equal values is now one row. The order of the two rows no longer changes the result. A second import of the same file still adds nothing.
