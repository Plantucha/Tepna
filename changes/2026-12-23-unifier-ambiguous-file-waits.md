---
bump: patch
type: fixed
brief: none
---

Hold an ambiguous file in the Data Unifier until the reader picks its adapter. The card shows each claim with its confidence, and the page reads nothing from the file before the pick. The router rounds the difference of two confidences before it compares the difference with 0.15, so 0.95 against 0.80 is not ambiguous. The download name starts with the name of the source file. The count row prints the count alone, and the unit has its own row. The status line says "usable and valid".
