---
bump: patch
type: fixed
nodes: [OxyDex]
---

OxyDex gives the confirmed-apnea count a chance level that holds at a high surge rate.

- Before, the chance level was the surge rate times the window, with a limit of 1. At 50 surges per hour it expected 40 matches of 40. A true confirmation could then read "at/below chance".
- Now OxyDex shifts the real surges in a circle inside the window that the night and the ECG share. It matches each shifted train with the same rule as the real one. It uses 80 fixed shifts and leaves out each shift below 90 s.
- The card, the CSV line and the export give the count, the expected count and p.
- With no shared window, the expected count and p are null with a reason. The card then does not assert the count.
