<!--
Copyright 2026 Michal Planicka
SPDX-License-Identifier: Apache-2.0
-->

# Pre-statement 2, draft 2: a run rule for the AF screen of ECGDex, after the repair of the tool

**State:** a draft. It has no stamp and no GO. The repaired tool saw made-up input, and it read the headers of the two sets. It opened no signal.

**Changes from draft 1, by #30170:** section 2 has the check of the known records. The result shows half A by channel rule.

**The order:** the owner ordered the repair of the tool on 2026-12-28 (board #30160). One new run is possible after a read by Tern, a stamp and a GO by Kestrel.

## 1. The first run and its fault

- The first plan is `pre-statements/2026-12-27-af-run-rule-study.md`, SHA-256 `c07ffe929ef923e008792484955366bdab6e9a236adcf8a2c37bf7da52ffe81b`.
- The first result is `pre-statements/2026-12-27-af-run-rule-study.result.md`, SHA-256 `644e250ba994647e482839d9a81aa9f886c7f96afe332976539a33471c38a88c`. Its status is `UNKNOWN`.
- The tool took only a channel with the name of lead II. It left out 256 of the 560 records of half A.
- The first plan, the first result, their stamps and their commit stay as they are.

## 2. This run is not blind

**The figures of 327 records were known before this plan.** These are 304 records of half A and all 23 records of `afdb`. The first result holds the figures.

- **R2 and R3 have no new record.** The first run read all of `afdb`, and it met both gates there.
- **R1 has 256 new records.** In the first 304 records, the candidate removed 2 of 22 false alarms.
- `UNDERPOWERED` is not possible any more. The 22 alarms and the 10 records that the base found are over the two lower limits.

**The check of the known records.** The code is the same, so the known records must give the same figures again. I compare these lines by hand with the output of the first run, SHA-256 `2804856c2199860e48410f5957c8b60f1f2a1a60efa5b3057ef9689620c5c9ef`:

1. `afdb`: the alarm table with its three classes, gate R2, gate R3 and the table of episodes.
2. Half A: the line "channel by lead II", against the line of half A in the first run. It has the records, the base alarms, the candidate alarms, the removed alarms and the `insufficient` ones.

If one figure differs, the status is `UNKNOWN`. The tool does not make this comparison, so it can still print `FAIL` or `PASS`. The result text then gives both words, and `UNKNOWN` holds.

**What R1 still needs.** The sum uses the exact limit of the first plan:

| new false alarms in the 256 records | the candidate must remove |
|---|---|
| 16 or fewer | not possible |
| 17 | 17 |
| 20 | 18 |
| 30 | 22 |
| 40 | 26 |

**So I expect `FAIL`.** `PASS` needs 17 or more new alarms, and the candidate must remove most of them. In the first records it removed 2 of 22. The value of this run is a complete count of the false alarms, and not an open question about R1.

## 3. What changed

1. **The channel of half A.** The rule comes from the false-alarm study of 2026-12-19. It says: "The tool takes lead II. If no lead has that name, it takes the first channel with ECG in its name."
2. **The headers come first.** The tool reads each header before it opens a signal. The run stops with `UNKNOWN` when more than 1 % of the 583 records have no usable header.
3. **A new mode, `--headers`.** It prints the count of usable records and stops. It opens no signal.
4. **A split of half A.** The result has one line for each half of the channel rule. No gate reads the split.

## 4. What did not change

- Sections 2 to 7, 9 and 10 of the first plan hold. Only point 5 of its section 5 has the new channel rule.
- The rule needs a run of 6 windows. The limits of 30 % and 8 %, the gates R1 to R3 and the seed stay. **Nobody looks for another length.**
- The code of ECGDex is that of the first run. The tool holds the hash of eight modules. `main` has a newer `ecgdex-dsp.js` and a newer `analysis-stats.js`, so the run uses the branch of the tool. That branch starts at `a3420fa669`.
- The result prints no RMSSD, no heart rate and no spread of the intervals.
- Half B and `mitdb` stay shut, with each other set of the closed list in the first plan.

## 5. The header count

The mode `--headers` ran on 2026-12-28 at commit `dc54ad73d859dbee796c810912ee565726a57ee8`.

| set | records | usable | by which rule |
|---|---|---|---|
| half A | 560 | 560 | 304 by lead II, 256 by ECG in the name |
| `afdb` | 23 | 23 | signal 1 |

## 6. Limits

- A channel with the name `ECG` does not say which lead it is. The limits of `AF_RULE` read the time between beats, and not the shape of a beat. A weak lead can still give more beat errors.
- The split of half A by channel rule describes only. A difference between the two lines can come from the people, and not from the lead.
- The limits in section 10 of the first plan hold.

## 7. The order of the work

1. Tern reads this plan and the tool.
2. The plan gets its stamp. Kestrel gives the GO.
3. One run. The result file gets its own stamp, whatever it says. Before a push of the result, I ask.

## 8. The hashes and the run

| item | SHA-256 or commit |
|---|---|
| tool `tools/af-run-rule-study.mjs` | `fdf3697eb9b88c04a15ead5bbda4b48207e9b8f7d52e2050f6aa82e0ea4bf25c` |
| commit of the tool | `dc54ad73d859dbee796c810912ee565726a57ee8` |
| list of half A | `9002f03220b3b3174da037cc5736ea27e38dda0393b9b761af6f51046ad3f8f5` |
| list of `afdb` | `769e7b7eb3cafd574dcb73e932dcbb78913f3e8abad10c0ed5972ffa0ec6b66f` |
| age table of half A | `59d466e5cfd0cc5adec0af200c86d569dac7a4153ad95b7c452582f26a114a28` |

The run is one command, from that commit. It is the command in section 12 of the first plan, with these values.
