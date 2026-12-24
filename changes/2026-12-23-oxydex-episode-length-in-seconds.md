---
bump: patch
type: fixed
---

OxyDex now gives the length of a periodic breathing episode in seconds, from the stamps of its first and last rows. It gave the count of rows, so the length was short when the file had missing rows. The Integrator adds this length to the start of the episode.

A hole in the file that is longer than one breathing cycle can last (130 s) now ends the episode. Before, the rows on the two sides of the hole read as neighbours. A night with such a hole can show a different number of episodes.

If the stamps give no length, the export writes `null`.
