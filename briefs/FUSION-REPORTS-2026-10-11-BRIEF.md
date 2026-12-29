<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->
**Status:** IN-PROGRESS (**2026-12-22 (Heron), re-read against main:** §7 gives a measured answer for no apnea typing column, no CPAP ↔ SpO₂ column and no body position column. Kestrel ruled on board #18482 that an answer is not a defect, so these columns get no row in `briefs/RESIDUE.md`. §6 still names a residue row as the only way out, so the owner may reword §6. The history of the time server waits for a collector that samples its `/metrics`. Verified 2026-12-17: the clock agreement report of §2a is BUILT, and a night click opens it as the *Clocks* column of the *Fused & derived* tab. On 2026-12-19 the heart response of §2b is BUILT for the scored events, as the *Event response* column, and §7 gives the measured reason for no CPAP ↔ SpO₂ column. On 2026-12-20 the mask leak report is BUILT as the *Mask leak* column, and §7 gives the measured reason for no body position column. On the same day the breathing-rate check of §2a is BUILT as the *Breathing rate* column, and §7 gives the reason for no apnea typing column. The *Trends* tab of §2b is BUILT too, and so is the week view of §2c with its disruptor table. The signal of each sensor and its pair with the packet delay (§2c) are BUILT on the same day. The history of the time server is not built. Triage of 2026-11-04 (Magpie): no other §2a producer has a link from `capture-host/monitor.html`) · **Created:** 2026-10-11 · **Owner ask:** 2026-10-11 ("any ideas what other reports to put in fused and derived? what else can be calculated?", then "Fusion reports: i like it, write it up") · **Surface:** the Nights view's *Fused & derived* tab (proposal relayed 2026-10-11)

# Fusion reports — what the box's recordings can answer together

## 1 · Why this exists

The Nights view's *Fused & derived* tab shows five multi-device tools today: Integrator, 3-corner hat, 3-hat fused, PAT and PAT fused. The box records more pairs than those five use. Four further analyses are already **built and validated somewhere in the repo**, but no night page reaches them. Four more are **computable from streams the box already records**, but nothing joins those streams yet.

This brief lists them all, plus the timing-and-disruptors report the owner added (§2c), with:
- their inputs;
- the question each answers;
- the piece that already exists;
- what is absent before a click on the Nights page can run it.

It builds nothing. Each report becomes its own unit when someone picks it up.

Rule 0, run on rig with the bge-m3 index on 2026-10-11:
- `cross-device fused analysis CPAP events SpO2 desaturation alignment` → `tools/cpap-oxy-couple.mjs`, `CPAP-REAL-CORPUS-2026-07-11`, `OXYDEX-NODE-EXPORT-ENVELOPE-FOLLOWUPS-II`;
- `ECG-derived respiration respiratory rate compared with CPAP flow` → `resp-acc-analysis.html`, `METROLOGY-METHOD-ADOPTION-2026-08-14`, `papers/cpap-flow-reference.html`;
- `sleep staging from accelerometer heart rate fused` → `MULTI-SENSOR-DERIVATIONS-2026-07-16`;
- `cardiorespiratory coupling multi-device night report` → `OXYDEX-PB-DETECTOR-2026-08-09`, `ECGDEX-CARDIOPULMONARY-COUPLING-2026-07-30`.

## 2 · The reports

### 2a · Built, not reachable from a night

| report | inputs | question | what exists | missing |
|---|---|---|---|---|
| **Apnea typing** | H10 or Verity motion (MotionDex effort) + AirSense events | Is each CPAP-scored event obstructive (effort continues) or central (no effort)? | Integrator fusion, `APNEA-TYPING-FUSION-2026-07-18` (DONE): MotionDex's per-epoch effort series ingested by the Integrator | **No column** (2026-12-20, §7): the Integrator withdrew the type, because chest effort falls in both classes |
| **CPAP ↔ SpO₂ coupling** | AirSense events + O2Ring desaturations | Do the ring's desaturations coincide with the CPAP's events more often than chance? | `tools/cpap-oxy-couple.mjs`: event↔event match with a circular time-shift null (±5–15 min), reported as lift; primitive `event-coupling.js` (`EVENT-COUPLING-2026-07-13`, REFERENCE) | **Not built, and one night cannot answer it** (measured 2026-12-19, §7): no archived night holds enough of both event types for its own chance level. The pooled CLI stays the report |
| **Breathing-rate check** | H10 chest ACC + AirSense flow | Does the chest strap's breathing rate agree with the CPAP's flow? | `resp-acc-analysis.html` ("Chest-ACC respiratory rate vs CPAP flow"); ECG-derived respiration in ECGDex (`ECGDEX-EDR-RESP-ACCURACY-2026-07-31`, DONE, with a known 8–12/min band left open) | **Built 2026-12-20**: `breathing-rate-night.html`, the *Breathing rate* column (§7). **2026-12-23:** two more signals beside the strap, each with its own verdict: the R-peak height of the H10 ECG and the beat intervals of the Verity Sense pulse. Both are `experimental`, because no real night has been read with them |
| **Clock agreement** | any two or more devices' CLOCK sidecars | Did the devices' clocks agree all night, and where did one step? | `DexClock.hostAxis` (Clock Contract §7), `CROSS-DEVICE-DRIFT-AND-CLOSURE-2026-08-01` (DONE: drift is measured and bounded by the host axis); every night folder carries `Tepna_*_CLOCK.csv` | **Built 2026-12-17:** `clock-agreement-night.html`, which the *Clocks* column opens. It reads the packet arrival logs (each row pairs a device stamp with a host stamp) and the host clock logs. It reads a change of the offset between two devices, and not the offset itself, because each connection has its own link delay |

### 2b · Computable, not yet joined

| report | inputs | question | piece that exists | missing |
|---|---|---|---|---|
| **Events by body position** | H10 chest ACC (posture) + AirSense events + O2Ring desaturations | Events per hour supine vs lateral vs prone. Is the apnea positional? | MotionDex body position (gravity-vector decomposition: supine / lateral / prone / upright, `motiondex-dsp.js`) | **Not built, measured 2026-12-20 (§7):** the archive holds one posture and almost no time in another, so no night can compare two |
| **Heart response per event** | H10 (RR) + AirSense events or O2Ring desaturations | For each event: how far heart rate rose, and how deep SpO₂ fell after it, i.e. how hard each event hits rather than how many there were | `event-coupling.js` windows; ECGDex RR; OxyDex desaturation detection | **Built 2026-12-19 for the scored events:** `event-response-night.html`, which the *Event response* column opens. The events keep their spacing and move round the night for the null. The archive shows the rise BEFORE the event and not after it (§7). Not built: how deep SpO₂ falls after each event |
| **Mask leak vs oxygen** | AirSense leak (EDF) + O2Ring SpO₂ | Does SpO₂ fall during high-leak stretches? | CPAPDex reads leak; OxyDex SpO₂ | **Built 2026-12-20:** `mask-leak-night.html`, which the *Mask leak* column opens. Each stretch is compared with the 5 min on each side, and the whole set moves round the night for the null. Both control the time of night |
| **Across nights** | many nights | Trends: solid-night rate, events per hour, ODI, HRV week over week; change after a CPAP setting change | `treatment-response-analysis.html` (change-point method, validated on planted data); `sensor-trio-power-analysis.html` | **Built 2026-12-20** as the *Trends* tab of the Nights view, fed by the per-night exports (§7) |

### 2c · Timing and disruptors (owner ask, 2026-10-11)

The owner pointed at the GPS time server's own 7-day graphs (a CenterClick NTP250, its `/graphs-7` page): temperature, PLL frequency, memory, CPU, NTP packets, NTP jitter, GPS SNR, satellites. They asked for the same view on our side, for one night and for a week. The aim is to see whether time coupling moves with the things that disturb it.

It **grows the clock-agreement report of §2a** into one report with a night view and a week view. **2026-12-17:** the night view of the clocks is built (§2a). **2026-12-20:** the week view and the disruptor table followed, in the *Trends* tab (§7). The signal strips and the pair of signal and delay followed on the same day. The history of the NTP250 is not built, so the pair of temperature and PLL frequency waits for it.

**Already recorded per night** (measured on vigil, 2026-10-10 folder):

| what | file | cadence | carries |
|---|---|---|---|
| host clock quality | `Tepna_*_CLOCK.csv` | ~2 min | chrony reference (PPS / NTP250), `jitter_us`, `root_dispersion_ms`, `chrony_skew_ppm`, `timebase` |
| sensor-vs-host timing | `*_PMDARRIVAL.csv` | every packet (155,479 rows for one H10 file) | BLE arrival jitter, device-clock drift against the host |
| link quality | `Tepna_*_LINK.csv` | ~10 s | RSSI, connected, frames dropped and duplicated, `link_epoch` (reconnects) |
| clock-sync events | `CLOCKSYNC.csv` | per event | sync attempts, deferrals, failures |
| disruptors | daemon journal | per event | restarts, stored-data pulls, Wi-Fi up for the CPAP harvest, adapter recovery, the 09:00 QC digest, the AS11 shadow poll (~34 s) |

**Missing: the time server's own history.** The NTP250 renders its history as images. `/metrics` (Prometheus text) gives only current values:
- `ntp_jitter_seconds{clock,system}`, `ntp_pllfreq_ppm`;
- `gps_sat_count{seen,used}`, `gps_signal_strength_db`;
- `system_temp_celsius`, `system_cpu_ratio`, `ntp_packet_rate_per_seconds`.

A collector must sample it. Vigil's own chrony history needs no collector: `CLOCK.csv` already carries it.

**A first observation, which is the kind of question this answers:** on 2026-10-10, `jitter_us` read 4.9 µs while chrony followed the NTP250. After the switch to vigil's own GPS PPS at 17:47, it read 45–85 µs. Either the PPS setup costs jitter, or chrony's figure means something different per source. Unexplained.

**Views:**
- **Night:** stacked lanes on one time axis:
  - host clock jitter and dispersion;
  - each sensor's arrival jitter (p50 / p95 per minute);
  - device-clock drift residual;
  - RSSI;
  - the NTP250's GPS and temperature.

  Disruptors are drawn as markers across every lane.
- **Week:** the same lanes at 5-minute bins, one band per night.
- **Correlation:**
  - per disruptor type, the change in arrival jitter and host jitter in a −5…+10 min window, against the same window at shuffled times (lift);
  - for continuous pairs (RSSI ↔ arrival jitter, temperature ↔ PLL frequency), a lagged correlation against a circular-shift null;
  - we report no co-occurrence without its null.

**Requirements set by the owner (2026-10-11): "make sure that history collector is passive and won't jitter more that time and any of this should be automatic without any tokens or human hand needed."**

1. **Passive.**
   - One HTTP GET of `/metrics` per 60 s, with a 2 s timeout, at a fixed random second offset, never aligned to :00.
   - We ask nothing else of the NTP250. We write nothing to it.
   - No NTP queries of our own: chrony already polls it, and the collector only reads chrony's state through `chronyc -n tracking` / `sourcestats`, which are read-only.
   - One process, standard library only, at `nice 19` and `ionice -c3`.
   - A failed or slow read writes an empty row with the reason (§∅). It never retries inside the minute.
2. **Proven not to add jitter, measured not assumed.**
   - Before the collector is enabled for good, run it for a pre-stated A/B: ≥ 24 h on and ≥ 24 h off, interleaved in 6 h blocks.
   - Compare chrony's PPS offset RMS and `jitter_us` from `CLOCK.csv` across the blocks.
   - We write the criterion before the run. The collector's blocks show no increase beyond the off blocks' own block-to-block spread.
   - Emit one `tepna.verdict/1` (`gate: timing-collector-is-passive`).
   - If it FAILS, we lower the collector's cadence and re-run the test. We never enable it on an assumption.
3. **Automatic, with no tokens and no human hand.**
   - The collector is a systemd unit plus timer, installed by the box's normal deploy. It is the owner's deploy, once.
   - It appends to a box-local daily file beside the nights (`/srv/tepna/timing/NTP250-YYYY-MM-DD.csv`), with retention under the box's existing policy.
   - The night and week analysis is a plain script run by a box timer after each night closes. It writes `TIMING-VERDICT.json` and a per-night summary the page reads.
   - The page renders in the browser from those files.
   - No step calls a model, needs an agent session, or waits for a person. A collector that stops writing is caught by the same timer and shown on the monitor, not discovered by someone looking.

## 3 · Rules every report inherits

- **One `tepna.verdict/1` per report per night** (§🧾).
  - We state the criterion before we read the data.
  - A report whose inputs are absent is `NOT_RUN` with a named reason, never a zero.
  - A report whose window crosses a clock seam refuses with `clock-seam` (§∅, owner ruling 2026-09-17).
- **Co-occurrence is never reported without a null.** Two busy event streams always overlap. The lift against a time-shifted surrogate (`event-coupling.js`) is the minimum.
- **The clock-agreement result travels with every report on that night.** A report computed across a device whose clock stepped says so.
- **Evidence badges** (§🎫) on every surfaced number. Nothing here is `validated` on first build; each starts `experimental` or `heuristic` until it meets its own reference.
- **Local only**, as everywhere: no network, no literature value fetched at runtime.

## 4 · Not proposed

- **PAT as a vascular or blood-pressure surrogate.** `INTEGRATOR-PAT-VASCULAR-2026-07-18` ran Phase 0 twice and both runs were NO-GO. We closed it as EXECUTED-AND-REFUTED and it does not return as a report. The existing PAT and PAT-fused pages stay as they are.
- **Sleep staging from fused motion and HR** is a research question (`MULTI-SENSOR-DERIVATIONS-2026-07-16`), not a report on existing pieces.

## 5 · Order

1. **Timing and disruptors (§2c)**, which includes clock agreement, because every other report's honesty depends on it. Its passive-collector A/B (§2c requirement 2) runs before anything else in this brief.
2. (**Apnea typing** and **CPAP ↔ SpO₂ coupling** stood here until 2026-12-20; §7 says why they get no column.)
3. **Heart response per event** (built 2026-12-19) and **mask leak vs oxygen** (built 2026-12-20), both in §7.
   (**Events by body position** stood here until 2026-12-20; §7 says why it gets no column.)
4. **Across nights** (built 2026-12-20, §7). The **week view of §2c** followed on the same day (§7). The collector for the NTP250 remains, and the owner installs it.

## 6 · Done when

This brief is DONE when each report in §2 is one of:
- built and reachable from a Nights click, emitting its verdict;
- moved to `briefs/RESIDUE.md` with the measured reason it cannot be built.

No report counts as done because its column renders. The click must load the night and run the analysis.

## 7 · What the archive said (2026-12-19 and 2026-12-20)

**Heart response per event.** The module of the page read each archived CPAP night, and 75 nights gave an answer
over 882 events (856 central apneas). Of the other nights, 234 have no clock file and 26 have under 5 usable events.
Another 4 have no heartbeats, and 2 have too few places to compare with.

| change of mean heart rate | nights above chance | median (10 to 90 %) | smallest change a night resolves, median |
|---|---|---|---|
| 15 s before the start, over 90 to 30 s before it | 56 of 75, each one up | +6.0 bpm (1.4 to 12.4) | 3.4 bpm |
| 15 s after the end, over the 15 s before the start | 64 of 75, each one down | −8.2 bpm (−14.6 to −3.7) | 3.8 bpm |

- The question of §2b asked how far heart rate rises after an event. On this corpus it does not rise.
- It peaks in the 10 s before the start. By the end of the event it is below its earlier level.
- A rise before a central apnea agrees with an arousal, a movement or a deep breath that comes first. The heart
  rate alone does not separate the three.
- The windows came from the pooled profile of the same archive. This is a description, not a blind test.
- One subject on CPAP, and 25 obstructive apneas in all: nothing here speaks for them.

**Mask leak vs oxygen (2026-12-20).** A rule written before the first read asked for 20 nights that can answer. A
night can answer with 3 stretches of high leak and 10 min of them under the ring. The page module read each archived
CPAP night, and 33 nights gave an answer over 180 stretches and 16.8 h.

| change of mean SpO₂ during high leak | nights above chance | median (10 to 90 %) | smallest change a night resolves, median |
|---|---|---|---|
| from 20 s after the start, over the 5 min on each side | 2 of 33, both down | −0.08 points (−0.26 to +0.21) | 0.44 points |

- On this corpus a high leak leaves SpO₂ where it was, to within half a point in a typical night.
- Chance alone gives about 1 night of 33, so 2 nights are no evidence of an effect.
- The change is below zero on 24 of 33 nights. No rule asked for that count before the read, so it is a lead and not a
  finding.
- Of the other nights, 234 have no clock that places the card and 41 have no long leak. Another 32 have too little
  leak under the ring, and 1 has too few places to compare with.
- One subject on CPAP, on a machine that holds its pressure against a leak. A larger leak can act otherwise.

**Breathing-rate check (2026-12-20).** The code held the rule before the page read its first night. At most
1 in 40 other times of the same night can be as close as the strap. The strap must also be 2 br/min or less apart on
average, over 120 windows or more. The page module read each archived CPAP night, and 102 nights gave an answer over
77,785 windows of 60 s. The windows start 30 s apart.

| per night, 102 nights | median (10 to 90 %) |
|---|---|
| strap from flow, mean distance | 0.94 br/min (0.76 to 1.25) |
| the same strap moved to other times of that night | 1.73 br/min (1.48 to 2.09) |
| two ways to count the same flow | 0.68 br/min (0.58 to 0.87) |
| strap minus flow, mean | −0.68 br/min (−0.99 to −0.48) |
| windows within 2 br/min | 90 % (85 to 93 %) |

- The strap passes on each of the 102 nights. The largest mean distance of one night is 1.65 br/min.
- The strap reads low on each night. `papers/acc-respiratory-rate.html` reports the same sign for its scored nights.
- Of the 342 nights, 233 have no clock that places the card, and 4 have no common time. One has no strap file, 1 has a
  clock step and 1 is too short.
- In the 102 nights, 3,745 windows have no strap data and 1,834 give no clear rate. The figures do not include them.
- One subject on CPAP. Nothing here speaks for a sleeper with no mask.

**Apnea typing (2026-12-20).** The Integrator withdrew the type, so a column has nothing to show. The measurement is in
`papers/effort-typing-null.html`, and `tools/effort-event-window.mjs` makes it again. It covers 94 nights, 921 central
and 35 obstructive apneas.

- Chest effort falls to 0.23 of the night level in a central apnea, and to 0.33 in an obstructive one.
- The two separate weakly: AUC 0.69, with an interval of 0.58 to 0.81.
- The corpus holds 35 obstructive apneas in 94 nights, so one night cannot test a type at all.

**Events by body position (2026-12-20, corrected 2026-12-29).** The same kind of rule asked for 20 nights with two
postures, and 1 of 101 nights had them. The chest strap reads 603.7 h supine, no prone hour and 7.1 h in another
position, with the mask on.

- The first text called the 7.1 h "upright". The posture rule had two axes of the strap the wrong way round (#9474).
  These hours can be side sleep. Nobody read the nights again, so the brief gives no split.
- The new rule can divide only the 7.1 h, so the answer stays: no column.
- Of 1,071 events, 955 lie in supine time and 7 in the other position. Another 14 have no clear posture, and 95 lie
  where the chest data is absent.
- The first text also gave a roll of the trunk. Its axis is not known, so this text withdraws the figure.
- A rate per posture needs a second posture.

**CPAP ↔ SpO₂ coupling.** `event-coupling.js` refuses a night below 3 hits expected by chance. Of 143 nights with
both event types, none reaches 3 in a window of 30, 60 or 90 s. The median night expects 0.01 to 0.05. A column with
that report gives a refusal each night, so the report stays a pooled one.

**Trends across the nights (2026-12-20).** The *Trends* tab of the Nights view shows four figures, week by week:
solid nights, breathing events, ODI-4 and rMSSD. `tools/night-trends.mjs` runs after the daily fold and writes one
small file. The page draws that file and computes nothing.

- The tool compares the last 28 days with the 28 days before, by rank-sum. Each side needs 10 nights.
- Nights in a row are alike. So the test shrinks its statistic by the lag-1 correlation of the ranks.
- The limit is 0.05 / 4. Over 6,000 simulated quiet pairs, 1.0 % gave a false change for independent nights. For a
  lag-1 correlation of 0.3, 0.5 and 0.7 the share was 1.9 %, 2.1 % and 2.4 %.
- The same simulation found a step of 1.5 SD in 99 % of independent pairs. At a correlation of 0.3, 0.5 and 0.7 it
  found 86 %, 60 % and 32 %. So a quiet figure is no proof of a steady sleeper.
- Two folds can come from two versions of the analysis code. The tab says so when a changed figure has that.

On the archive all four figures have a comparison: 78, 139, 76 and 75 nights. One figure changed, and the analysis
code changed in the same weeks. The card holds 143 days with one set of CPAP settings. So the "change after a CPAP
setting change" half is built and tested on planted days, and it waits for a first real change.

**What delays the sensor packets (2026-12-20).** A second card in the *Trends* tab answers the disruptor half of §2c.
`tools/timing-disruptors.mjs` runs after the daily fold, over the packet files of the ring, the Verity and the chest
strap, and over the journal of the capture program.

- A packet is late when its delay is in the slowest 1 % of its own file. A late second holds one such packet or more.
- The tool counts the late seconds from 2 s before an event to 5 s after it. §2c asked for −5…+10 min, but the delays
  end within seconds, so a window of minutes dilutes them.
- The chance level comes from 1,000 turns: the whole set of events moves round the night with its own rhythm.
- A kind stands out when at most 1 turn reaches its count, at 1.5 times chance or more.
- A kind needs 30 events, or it has no answer.
- The memory line of each minute is the control. It disturbs nothing, so it must not stand out.

| work of the capture computer | 4 nights, 33.9 h | 10 nights, 70.9 h |
|---|---|---|
| the CPAP step holds the program | **2.63 ×**, 12.7 % | 0.94 × |
| a Bluetooth message holds the program | **2.34 ×**, 0.65 % | **2.66 ×**, 0.51 % |
| the live night check | **1.74 ×**, 1.2 % | 1.29 × |
| a sensor connects | too few | **2.17 ×**, 0.77 % |
| a slow disk write | too few | **2.18 ×**, 0.26 % |
| other work holds the program | too few | **2.71 ×**, 0.15 % |
| a page request holds the program | 2.55 ×, does not stand out | too few |
| a copy to the archive | 1.18 × | 0.99 × |
| an open monitor page | 1.25 × | 0.85 × |
| the control line | 1.07 × | 0.99 × |

Bold means that the kind stands out. The percentage is its share of all late seconds above chance.

- The CPAP step held the program 1,403 times in the first 4 nights and 102 times in the later 10. Its effect went with it.
- In the later nights, all the kinds that stand out explain under 2 % of the late seconds.
- The radio is the first candidate for the other 98 %. The next section tests it.
- Copies to the archive, the CPAP connection and an open monitor page show no effect.
- Wi-Fi changes and program starts have no answer: none happened while a sensor sent data.
- A log line can wait behind a busy program too. So the table shows company, not cause.

**A weak signal keeps company with late packets (2026-12-20).** The same card shows the radio signal of each sensor,
from the link files. A minute is weak when its middle reading is in the lowest tenth of that sensor in that folder.
The late seconds of the same sensor count. The weak minutes turn round the night as the events do.

| the signal is weak | 4 nights, 33.9 h | 10 nights, 70.9 h |
|---|---|---|
| chest strap | **1.84 ×**, 7.2 % | **1.78 ×**, 6.5 % |
| Verity | **3.70 ×**, 6.4 % | **2.92 ×**, 4.0 % |
| ring | 1.47 ×, 0.7 % | 1.90 ×, 1.2 % |

The second table compares the signal with the delay, minute by minute. The delay is the one that 95 % of the packets
stay under. The middle 95 % of the turns lie between −0.12 and 0.21 in each case.

| rank correlation of signal and delay | 4 nights | 10 nights |
|---|---|---|
| chest strap | **−0.54** | **−0.41** |
| Verity | **−0.38** | **−0.39** |
| ring | **−0.36** | **−0.41** |

- All six values lie far outside chance. The link is strongest in the same minute, or one minute later.
- A weak signal holds about 11 % of the late seconds above chance. No work of the computer holds as much over 14 nights.
- So the place of the radio and of the sleeper is the first thing to test. Work on the program comes after it.
- The rules came before the archive. The first run read the link files of one folder only, and they end at midnight.
  The second run reads the next folder too. The first run had the same signs, over a third of the minutes.
- This is company, not cause: a turn in bed can change the signal and the delay together.
- The signal reading exists only while a link holds. It cannot see a lost link, as the brief
  `VIGIL-COEXISTENCE-AND-RANGE-2026-07-26` measured. The row "a sensor connects" covers that case.
