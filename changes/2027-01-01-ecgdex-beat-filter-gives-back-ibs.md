---
bump: minor
type: fixed
brief: none
---

ECGDex keeps clean heartbeats that stand beside a short noise burst. Before, the filter for noise took all beats out within about 15 seconds of the burst. The heart-rate numbers and the beat types now use one rule.

- A beat comes back only when it is in a run of 5 or more beats that both detectors found and that no repair changed.
- The run must not be much faster than the record. Its intervals must reach 80 % of the median interval.
- The filter must keep a beat within 60 seconds of it. A dropout ends a run.
- The 5 beats and the 60 seconds come from made-up records, and no published source gives them. The 80 % is the 20 % limit of Malik that the beat repair uses, and its use here is new.
- A clean fast burst in a steady record still loses most of its beats.
- False beats at an even rate near the heart rate can come back. No test separates them from a true rise of the heart rate.
