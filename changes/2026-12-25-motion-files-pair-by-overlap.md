---
bump: patch
type: fixed
brief: none
---

Pair a chest motion file with an arm motion file only when the two recordings overlap in time. The nearest start within 24 hours was sufficient before. Thus the arm file of the next night could join the chest file of this night. With two chest files, the order of the files chose the pair. The longest overlap now wins, in each file order.
