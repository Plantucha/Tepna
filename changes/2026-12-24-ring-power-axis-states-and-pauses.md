---
bump: patch
type: fixed
brief: none
---

The power axis of the O2Ring now shows the radio state that the ring has, and it gives a pause its real reason.

- **A pull from a held link.** The charger and not-worn triggers start a pull while the live loop still holds the link. The pull then had no state and no owner, and a silent ring could cancel its earlier strikes. It now shows as a harvest from the moment the live link ends.
- **Live capture inside a cooldown.** The monitor showed the radio as off for the whole link. It now shows the live link, and the hold on pulls stays.
- **A disk error of the box.** A full or read-only disk gave the ring a strike. It gives no strike now. The pause starts at 10 minutes, doubles for each storage failure in a row, and stops at 30 minutes.
- **A success** ends the pause of an earlier strike. A cooldown stays.
- **The list of attempts** keeps the newest 16. Before, it grew for the life of the daemon.

An error text with the word `author` no longer reads as a refused authentication. An absent characteristic no longer reads as an absent ring.
