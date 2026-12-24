---
bump: patch
type: fixed
---

OxyDex now gives the length of a periodic breathing episode in seconds, from the stamps of its first and last rows. It gave the count of rows, so the length was short when rows were absent from the file. The Integrator adds this length to the start of the episode.

A hole in the file that is longer than one breathing cycle can last (130 s) now ends the episode. Before, the rows on the two sides of the hole read as neighbours. A clock that steps back by more than 60 s ends it too. A night with such a hole or step can show a different number of episodes.

If the stamps give no length, the export writes `null`. `tools/pb-agreement.mjs` leaves such an episode out of the burden and prints the count. It read 300 s before.
