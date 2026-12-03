---
bump: patch
type: fixed
brief: none
---

The CPAPDex co-import reads the node-export shape the fleet writes, and states each absence it meets (Tern batch 94, rows F1 to F4).

Every ECGDex and OxyDex export on main is `ganglior.node-export` version 2.1. The importer read the 2.0 summary shape alone. A real file then arrived as fifteen null fields, under a card that said "paired".

`normalizeEcg` now takes the recording span from `recording.endEpochMs` first. It falls back to `recording.durationMin`, `recording.durationSec` and `recording.durSec`. It takes the whole-record HRV summaries from `hrv.time` first and from the 2.1 `measurement` map second. A stated end that is not after the start measures nothing. The refusal then names the span keys the file carried, instead of saying the export carried no duration.

An ambulatory recording withholds its apnea screen. `apnea.reportable` reads `false`, the block states its own `suppressedReason`, and the node emits no autonomic surge. The importer could not tell that from a screen that ran and matched nothing. It published "0 % of 6 scored apneas".

The surge count, the matched count and the corroboration share are now null for a screen that did not run. Each carries the node's own reason beside it. A screen that ran and matched nothing still publishes its real zero.

The SA2 oximetry lane declines three ways. The device file carries no SpO2 channel, or the oximeter wrote no valid sample, or the coverage fell under the floor. All three collapsed into one boolean. The card then said the AirSense has no oximeter, about a lane that was present and unusable. Each session's own token now travels to the card.

The card carries one sentence for each refusal. It names both tokens when the sessions of one night refuse differently.

The OxyDex export writes its NSI block under the key `composite`. The importer read `comp`, which is the in-memory night's own name for it. The export key is read first, and the in-memory key still answers.

Source: Tern batch 94, rows F1 to F4 (board #11815, accepted #11817).
