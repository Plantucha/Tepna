---
bump: patch
type: fixed
brief: none
---

The cross-night fallback rows now carry every metric, and a one-item metric keeps every key (Tern batch 78, unit XC-2).

The fallback arm of `crossNightBlock` runs only where the shared envelope builder is absent. Its ECGDex rows carried 5 of 8 metrics, and its PPGDex rows carried 4 of 7. Each row now carries every metric of the node under the metric id. A metric with no finite value on the row is `null`, so the key stays in the JSON. The PulseDex fallback published no rows, and it now publishes them in the same shape.

The PPGDex fallback read its row date from `PPGDSP`. A partial bundle without that module gave `date: null` on a dated row. The fallback now formats the date with a local helper. The helper gives `null` for a stamp that is absent or not finite, as the envelope does. The ECGDex date helpers take the same guard.

The `crossNight` engine returned 12 keys for a metric with fewer than two items and 24 keys for two or more. The short return now carries all 24 keys in the same order. The median, the minimum, the maximum and each statistic that one item cannot give are `null`. The mean of one item stays that item. This change is in all eight `*-cross.js` copies of the engine, because the drift gate holds six of them byte-identical.
