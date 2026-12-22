---
bump: patch
type: fixed
---
The capture host reads each Polar settings menu with one tokenizer. A 4-byte or 16-byte setting no longer hides the sample rate or the channel count from the START command. The CPAP stream file skips a batch whose flow and pressure differ in length, and counts it. A session with two different totals still gets its final file. The Python verdict check refuses a threshold or a result that is not a finite number, as a JSON reader does.
