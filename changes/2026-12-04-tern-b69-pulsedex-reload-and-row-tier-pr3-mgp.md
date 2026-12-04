---
bump: patch
type: fixed
brief: none
---

# A reloaded PulseDex export states its refusal, and a review row states its own tier

A refused record carried its reason on the live page only. `pdBuildNodeExport` did not copy it, so a
reader who reloaded the export saw the em-dashes and no reason for them. The review card said nothing
either, because it reads the reloaded record.

`pulsedex-dsp.js` now writes `recording.hrvReason` on every export, as `null` on a published record
and as the token on a refused one. The key is unconditional, under the same ruling the seam channel
takes: a reader that must tell absence from a dropped field needs the key present. `pulsedex-render.js`
prints one note above the review card, and the sentence matches the token. A clock reason states that
the window is not one continuous stretch; `ectopic-run` states that the run filled the artifact window.

The timeline rows carried one tier for every impulse, the tier of the rMSSD. A stress peak reports a
stress estimate, which is a weaker grade, so the row overstated it. Each row now reads the tier of the
metric its own detector read, through a small impulse-to-metric map. An impulse the map does not name
states no tier, rather than borrowing one.

Tern batch 69 A7 and A8. The DSP edit moves the compute closure, so the three PulseDex fixtures were
re-run and re-verified, and the treatment-response yield was re-cut at paper scale: 233 tx and 239
flat, the counts the previous pin held. 21 new assertions read the exported key on a published and on
a refused record, execute the shipped note, and pin the tier of each impulse.
