---
bump: patch
type: fixed
---

On the breathing rate page, a hole in the ECG rows no longer counts as covered. The interval after a hole is the hole itself, and it added its full length to the cover of the window. Now the ECG leg reads the mask of the engine that marks such an interval, so that interval covers nothing. A window that a hole empties is then off.
