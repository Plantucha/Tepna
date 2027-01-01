---
nodes: [PpgDex]
bump: patch
type: fixed
date: 2027-01-01
---

**PpgDex no longer refuses a correct maximum heart rate on a recording with a high mean rate.** Before, a recording with a mean of 150 bpm refused an entry of 180.

- An entry must still be 140 bpm or more, and more than 45 bpm above your resting rate.
- The second rule now runs only against a resting rate. The mean of a recording that gives no resting rate is not one.
- When the page does not use your entry, the VO₂max card says so and gives the reason.
