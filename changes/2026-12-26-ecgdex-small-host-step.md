---
bump: patch
type: fixed
---

**ECGDex keeps the right place after a small step of the host clock.** The box writes a seam row only for a step over 60 s, so a host clock that went back 50 s left no row. At the next device step, the seam landed 50 s early. In a made-up record of 35 minutes, ECGDex then refused two epochs in place of one.

The parser now counts each step back of the host stamps of more than 1 s. The seam reader takes the place of a seam from the axis that the parser made, so the two cannot disagree.

**ECGDex no longer adds a packet at each reset of the counter.** At a step forward of more than 60 s, the axis went on by the full host interval. With one host stamp for each packet, that interval is a packet and not a hole. An interval of 1 s or less now counts as one sample there, as it already did at a step back.

**Limits:** a real hole of 1 s or less at a counter step is lost. Host steps back of 1 s or less are not counted, and their sum stays in the axis.

A seam can also be early after the host clock steps back 50 s and then forward 90 s. In one made-up record with steps at 20 s and 60 s, the second seam is 25 s early. That record is worse than before, when the seam was 1.5 s late. In a second record, with a third step 90 s back, the last seam is 18 s early. It was 89.5 s early before.
