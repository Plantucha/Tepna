---
bump: patch
type: fixed
---
HRVDex needs three equal measured values before it reads a PulseDex row and a vendor row as one measurement. Before, a vendor row with only its minute and its rMSSD lost its score to the PulseDex row. A pair with no rMSSD but three other equal values is now one row. The order of the two rows no longer changes the result. A second import of the same file still adds nothing.

HRVDex marks each vendor row that it reads with a score. A PulseDex row no longer replaces a marked row, so the vendor score stays. The two rows then stand side by side, and that morning counts two times. Before, a PulseDex row with equal values removed the vendor row and its score. A row that an older version stored has no mark, and the old rule still applies to it. A new import of the vendor file gives the mark to its stored row.
