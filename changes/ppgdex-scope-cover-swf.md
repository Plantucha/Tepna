---
bump: patch
type: fixed
brief: none
---

The PpgDex scope drew a beat with no quality score as a low-quality beat, with the red dot. It drew a span with no motion data as a calm span. The DSP gives no score to a beat where no inertial sample arrived, and the motion grid holds 0 there.

- The dot of such a beat is grey.
- The span has a grey shade. This grey is not the grey of a lost span.
- The legend names the grey mark. It also names the red dot, which had no entry.

No number changes. A session with no score array draws as before.
