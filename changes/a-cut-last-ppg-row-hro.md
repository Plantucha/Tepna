---
bump: patch
type: fixed
brief: none
---
`ppg_grid_check.py` judges a ring PPG file whose last row a stop cut. It uses the last complete row, does not count the cut one, and names the file in its report. Before, the whole file counted as unreadable. A cut in the `ns` column gave a wrong grid length.
