---
bump: patch
type: fixed
---
ECGDex: a hole in the ECG no longer makes a false rise of the surges, and the motion coverage stays between 0 and 100 %.

- The surge trend compares the first and the last third of the night. The thirds now come from the clock time, and each rate divides by the hours that have beats. A made-up night with a constant rate and a hole of 1 h read +64 %. It now reads 0 %.
- A third with less than 30 min of beats has no rate. If it is the first or the last third, the percentage is null and a reason stands beside it.
- The motion coverage divides by the span of the motion stream, not by the active time of the ECG. A held run counts only inside that stream. One made-up case read −556.9 % before.
