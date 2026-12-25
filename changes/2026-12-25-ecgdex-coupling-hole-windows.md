---
bump: patch
type: fixed
---
ECGDex: a hole in the beats no longer changes the breathing coupling values.

The code drew a straight line across a hole and then read that line as signal. The test was a made-up night of 4 h with a hole of 2 h. The high band share of the cardiopulmonary coupling fell from 99.5 % to 48.8 %. The phase lock fell from 0.956 to 0.51.

- A window that touches a hole has no vote now. The rule holds for the 512 s coupling windows and the 60 s phase-lock windows.
- The exports give the count of the windows used and of the windows left out.
- When no window is left, the values are null and a reason stands beside them.
