---
bump: patch
type: fixed
brief: none
---

# ECGDex: seven absence fixes from two review batches

1. The night mean HR and mean RR read no beat of a blanking run. The box's sidecar names the samples
   it never measured. The night figures now drop each interval whose beat sits in such a run. With
   fewer than two intervals left, the interval family refuses under the reason `blanking-span`.
2. The interval repair takes a neighbour only when that neighbour crosses no gap and sits in
   300 to 2000 ms. Before, a slot beside a removed span received a copy of the span.
3. A file whose beats cover no time gets no overnight grade. The grade reads the beat-covered time, and
   the message prints 0 covered minutes beside the file length.
4. Each 5 min epoch row carries `shortGapSec`: the seconds inside `coveredSec` that a hole under 10 s
   took. `coveredSec` does not change.
5. The CVHR index refuses under a reason when the record holds fewer than 60 beats.
6. The nocturnal QTc line breaks where a 15 min window has no delineated beat.
7. The ultra-short tier says that it annotates its four cautioned figures. It said "withheld", and they
   publish.
