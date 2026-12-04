---
bump: minor
type: fixed
brief: none
---

# CPAPDex pairs the leak lane by time, refuses a lane with no number in it, and names every absence it met

EDF gives each signal its own samples-per-record, so the leak lane and the mask lane can hold
different cell counts for the same span. The mask filter read the mask cell at the leak cell's own
index, so a leak lane at a quarter of the mask's rate reported the first quarter of the night and
called it the mask-on share. The lanes now pair by TIME: an equal cell count keeps exact index
pairing, an unequal one maps each leak cell onto the mask cell that covers it, and a lane with no
rate refuses under `leak-cadence-unpaired`.

A spread needs two samples. `_iqr` subtracts two percentiles of one sample and answers exactly 0, so
a single mask-on pressure sample published a measured zero spread at all three sites that publish
the metric. Each site now refuses below two samples and names the cause: `too-few-pressure-samples`
for the one-sample case, `no-mask-on-pressure-sample` for the mask that never came on. Each site
writes the reason key only when it holds a reason, so a session that measured a spread keeps its
export bytes.

A pressure lane and a leak lane whose cells are all non-finite each take their own token
(`pressure-lane-no-finite-sample`, `leak-lane-no-finite-sample`) instead of the absent-lane token,
and a leak lane that lost some cells carries `leakFiniteShare` beside the value. Each new token
reaches the reader through the CPAPDex reason prose, and the pressure tile draws the reason under a
refused spread.

A mask came on wherever a pressure cell read above zero, and `Infinity > 0` is true. A pressure lane
whose cells carry no number therefore read as mask-on for the whole session: the length guard passed,
the percentile helper answered `NaN`, and the panel published that NaN beside a measured badge and a
therapy time of 0.167 h. Every mask-on criterion and every usage numerator now takes a FINITE
positive cell, at the EDF session, at the codegen road and in `prepare`. A lane with no finite cell
publishes the median, the p95 and the spread as null, with `pressure-lane-no-finite-sample` on the
panel key, the mask key and the usage key; a lane with one finite cell among many publishes that one
measurement and counts only it. The pressure tile states the lane fault above its tiles, with the
count of sessions that met it.

A night's leak reason read two pooled booleans. A session that refused its unit therefore gave the
night the token for an absent leak channel, and two sessions with different absences left the night
one slot for two facts. The
night now collects the SET of session tokens, publishes it as `leakReasonSet`, and names a mixture
`mixed-absences`. One body picks the pooled token for the usage road and the leak road, and one body
writes the sentence the leak legend prints.

Tern batch 118 L1 and L2; batch 137 F1 and F2; batch 161 F1; batch 172 F1. 64 new assertions over
hand-built sets whose pressure lane runs at 0.5 Hz and whose leak lane runs at 0.25 Hz, with the
all-`Infinity` lane, the one-finite-cell lane and the two-session mixture among them.
