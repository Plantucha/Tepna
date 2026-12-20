---
bump: patch
type: fixed
---

**ECGDex: QRS, PR and QT start and end where the waves do, and a sharp beat gets its numbers.**

A person with a very narrow QRS complex got no beat types, no averaged beat, and no QRS, PR or QT. The program refused each lobe under 30 ms as not plausible. The floor is now 10 ms.

The QRS duration now includes the first and the last sample at the foot of the complex. The PR interval starts at the foot of the P wave. A slow drift before the complex is no longer read as a P wave. The QT interval ends at the foot of the T wave, and a T wave with two parts ends after its second part. Expect a slightly longer QRS and QT than before.

When the program finds no start of P or no end of T, the interval is empty and the chart draws no mark for it.
