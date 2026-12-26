<!-- SPDX-License-Identifier: Apache-2.0 · Copyright 2026 Michal Planicka -->
**Status:** IN-PROGRESS — 2026-12-26 (Plover, read against main: #8916 merged on 2026-12-25. U2 and U6 are built. U3, U4 and U5 are built in part, and §5 names what each one lacks. U1 and U7 are open. Tern ruled FIX on D1 to D8, board #24983. The probes P1 to P5 wait for the owner, and #8945 put their scripts on main) · **Created:** 2026-12-24

# One capture contract for each device of the capture host

**The question (owner, 2026-12-24):** find the errors of the capture devices, and propose one way of capture for all of them. Propose the deeper probes.

**The short answer.** Three runners do the same nine jobs, and each runner has its own copy. A repair goes into one copy and does not reach the others. Four of the eight faults below have that form.

The remedy is not a new framework. It is one list of nine duties, one shared helper for each duty, and one test that reads the list for each runner. The largest gain is the connect step: an absent sensor holds the one connect lock for about a quarter of all time.

Source of each number: commit `0e4ef67d1`, and the journal and the `LINK.csv` files of vigil. The study read logs, counters, sidecars and row counts only. It opened no signal of a night.

## 1 · The map

| | H10 and Verity | Muse Athena | O2Ring-S | AirSense 11 |
|---|---|---|---|---|
| Runner in `capture.py` | `run_polar`, 1,654 lines | `run_muse_athena`, 243 lines | `run_oxyii`, 1,062 lines | its own link code |
| How data comes | the sensor sends | the sensor sends | the host asks each second | the pump sends, and a file pull follows |
| Connect | `_connect` | `_connect` | `_connect_scan`: scan, then connect | `_cpap_ble_connect` |
| Holds `_CONNECT_LOCK` | yes | yes | yes | no |
| Time axis of the data | device clock | device clock (tick) | host-drawn for the PPG, no device column for the rest | device stamp |
| Second copy of the night | the sensor's own memory (Verity, H10) | none | the ring's own recording | the card and the spool |

`run_muse` and `run_viatom` are in the source too. No device of the box uses them.

## 2 · Errors, with population and window

**Window:** the journal from 2026-12-10 00:00 to 2026-12-24 23:14 EST. It holds 21,615 one-minute lines of the radio counter.

### 2.1 Connects

| Device | Worked | Tried | Ended by the 30 s limit | D-Bus error | Other |
|---|---|---|---|---|---|
| Muse | 35 | 4,928 | 4,603 | 257 | 13 |
| H10 | 22 | 4,598 | 4,441 | 111 | 10 |
| Verity | 425 | 1,661 | 1,159 | 63 | 11 |
| O2Ring | not counted | not counted | — | — | — |

The failure columns can miss the number of tries by a few, because a connect can be in progress at the edge of the window. Most of these connects are to a sensor that nobody wears. So this is **not** a failure rate of worn sensors. The same warning is in residue `2026-09-10-ring-connect-yield-is-not-a-failure-rate`.

The ring has 2,356 lines "not advertising". It has no count of tries (D6).

### 2.2 Drops of a link

Source: `LINK.csv`, folders 2026-12-10 to 2026-12-24, 139 files. The rows are 25 s apart, so a shorter drop does not show.

| Device | Hours linked | Drops | Drops for each 100 h | Median time to come back | Links that a daemon start cut |
|---|---|---|---|---|---|
| O2Ring | 124 | 37 | 29.8 | 113 s | 30 |
| Verity | 278 | 90 | 32.4 | 100 s | 96 |
| Muse | 93 | 29 | 31.1 | 125 s | 16 |
| H10 | 100 | 7 | 7.0 | too few | 21 |

The daemon started 124 times in the window. For the Verity and the H10, our own starts cut more links than the radio did. On the night of 2026-12-18, the loss audit gives 317.6 minutes to the daemon itself.

### 2.3 Faults found

| Key | Grade | Fault | Board |
|---|---|---|---|
| D1 | medium | A refused write of the ring or the Muse does not show in the status, the metrics or the monitor. It is in the journal only. | #24970 |
| D2 | medium | The Polar presence scan has no lock and breaks a connect of another sensor. 134 of 259 Muse `InProgress` errors fit in time; a shifted control gives 4 to 10. | #24970 |
| D3 | medium | A connect to an absent Muse, H10 or Verity holds the one lock for 30 s. | #24970 |
| D4 | low | The Muse runner does not wait while a radio recovers. | #24973 |
| D5 | low | The Muse runner writes one line for each failed connect, and the test list omits it. | #24973 |
| D6 | low | The ring's connects are not counted. | #24973 |
| D7 | low | The sidecar note of the night gives a wrong name for `OXYFRAME` and `OXYLIFE`. | #24973 |
| D8 | low | The Muse has no record of its GATT table. | #24973 |

D1, D4, D5 and D8 have one form: a helper exists, and the newest runner or the ring does not call it.

**The size of D3.** 10,203 limits of 30 s are 85 hours of 360. That is 24 % of the time: 13.6 % from 22:00 to 08:00 and 30.7 % in the day. This is a computed share. No log holds the time that a sensor waits for the lock.

## 3 · Differences: one job, two or more ways

| Job | H10 and Verity | Muse | O2Ring | Effect of the difference |
|---|---|---|---|---|
| Find before connect | no | no | scan of up to 15 s | D3 |
| Count the connect | yes | yes | no | D6 |
| Wait for a radio recovery | yes | no | yes | D4 |
| Log a link error | thinned | each one | thinned | D5 |
| Record the GATT table | yes | no | yes | D8 |
| Silence limit | 90 s, for each stream | 20 s, for the link | 90 s | the Muse reconnects sooner and does not read `stream.stall_sec`; the source says why a limit exists, not why it is 90 or 20 |
| End of a session | a named reason (`session_end`) | a stall flag only | a named reason | no cause of a Muse drop can be counted |
| Publish lost rows | yes | no | no | D1 |
| Live evidence record at close | yes | no | yes | the Muse night has no acquisition verdict from the live link |
| Worn verdict | yes | yes | its own rule | none found |
| Resume the file set | yes | yes | yes | none; this one is unified |
| Retry wait | `_retry_sleep` | `_retry_sleep` | `_retry_sleep` | none; this one is unified |

The last two rows show that the method works. Both started in one runner, and each runner now calls the same helper.

The CPAP link is a separate case. It uses its own radio and its own busy rule, and it holds no shared lock. In the window, 58 of 259 Muse `InProgress` errors fall near a CPAP link, and the shifted control gives 41 to 68. So I found no harm from it, and this brief leaves it as it is.

## 4 · The contract: nine duties

Each runner keeps its own task and its own protocol code. The contract covers only what does not depend on the protocol.

1. **FIND.** Under the lock, scan for the sensor for a short time. Connect only when it answers. When the scan cannot answer, connect as today.
2. **CONNECT.** One helper counts each try, each success and each failure class. It also records the time that it waited for the lock.
3. **YIELD.** Before a connect and during a session, stop for a radio recovery and for a pull that owns the link.
4. **IDENTIFY.** Record the GATT table and the firmware version once for each session.
5. **STAMP.** Write the host time of arrival and the device time from the same packet. Where no device time exists, the column says so. `DEVICE_AXIS_*` does this now.
6. **WRITE.** Publish `rows`, `rows_lost`, `flush_failures` and `fsync_max_ms` for each writer through one helper.
7. **WATCH.** Name a silence limit for each stream, with the reason for its value. Read it from the configuration.
8. **END.** Give each session one named end reason from `session_end`, and one acquisition record.
9. **RETRY.** Wait by `_retry_sleep`, and log by `_log_link_error`.

### What each device must change

| Duty | H10 and Verity | Muse | O2Ring |
|---|---|---|---|
| 1 FIND | add; move `_device_on_air` under the lock | add | meets it; use the shared helper |
| 2 CONNECT | add the lock wait | add the lock wait | add the count and the lock wait |
| 3 YIELD | meets it | add | meets it |
| 4 IDENTIFY | meets it | add the GATT table | meets it |
| 5 STAMP | meets it | meets it | meets it: the ring sends no sample counter (residue `2026-10-04-the-rings-stream-offset-field-is-device-dead`) |
| 6 WRITE | use the shared helper | add | add |
| 7 WATCH | write the reason for 90 s | write the reason for 20 s; read the configuration | write the reason for 90 s |
| 8 END | meets it | add | meets it |
| 9 RETRY | meets it | add `_log_link_error` | meets it |

### The guard

One table in the tests names each live runner and each duty. The test reads the source of each runner. It reds when a duty has no call and no written exemption.

Today `LINK_ERROR_SITES` is a list of this kind, but a person must add each runner to it. The new test takes its list of runners from the dispatch in `_spawn`, so a new device cannot be absent from it.

A source test proves that a call exists. It does not prove that the call works. So each duty also needs one behaviour test for each runner.

## 5 · Better ways, in order of gain for cost

- [ ] **U1 · One FIND step (D2, D3).** Scan under the lock before each connect of a Polar or the Muse. See the conditions and the size below. **This unit does not go on the box before P1 has a result.**
- [x] **U2 · One writer-health helper (D1).** One test asserts two publish places. It changes to "each live runner". Built in #8916: `writer_health`, and `capture-host/tests/test_runner_duties.py` reads the runners from `_spawn`.
- [ ] **U3 · The Muse meets duties 3, 4, 8 and 9 (D4, D5, D8).** Built in part, #8916: the recovery wait, the GATT table and the thinned link log. Open: `run_muse_athena` calls no `session_end`, so duty 8 has no named end reason.
- [ ] **U4 · Count the ring's connects and the lock wait (D6).** Do this before U1, so that U1 has a before and an after. Built in part, #8916: the scan and the connect of the ring each have a count. Open: no code records the wait for `_CONNECT_LOCK`.
- [ ] **U5 · The guard of §4.** Do this last, because it reds until U1 to U4 are in. Built in part, #8916: it covers the write health, the recovery wait, the link log, the GATT record and the retry wait. Open: it has no entry for the FIND step, the lock wait or the end reason.
- [x] **U6 · Correct the sidecar note (D7).** Built in #8916.
- [ ] **U7 · Fewer daemon starts while a sensor is worn.** Our starts cut 163 links in the window. First count which of the 124 starts came from the auto-update and which from a person. The owner decides on a rule.

Order: U4, U2, U3, U6, U1, U5. U7 is separate.

### U1: the conditions and the size

Tern set four conditions (board #24983):

1. The scan holds the lock for a short fixed time, and that time has a test. Until P1 runs, the time is 6 s, as in the present presence check.
2. A scan that cannot answer does not mean "absent". The runner then connects as it does today.
3. A scan never runs for a sensor with a live link.
4. A worn sensor that the scan does not see still gets a connect. After a few empty scans in sequence, the runner makes one full connect with no scan before it. The log counts these connects.

**Size.** The 10,203 tries of the window held the lock for 85 hours, 24 % of the time. With a scan of 6 s alone they hold it for 17 hours, 5 %.

Condition 4 costs part of that gain. With one full connect after each 5 empty scans, the figure is about 28 hours, 8 %. The count of 5 is an example. These figures assume the same number of tries.

**This changes an earlier decision.** `CONNECT-LOCK-DUTY-CYCLE-2026-08-09-BRIEF.md` put the presence scan outside each lock on purpose. At that time, an absent sensor held the lock for 42 s of connect, and a free scan of 6 s removed that cost. The price was not visible then: a scan with no lock can break a connect of another sensor (D2). The ring's connect took the lock for its scan on 2026-08-26 for the same cause.

So U1 pays 6 s of lock to remove the collision.

### What this brief does not propose

- **No orchestrator.** Two audits ruled that it is not needed (`OPERATIONAL-MATURITY-AUDIT-2026-08-27-BRIEF.md`, `CAPTURE-HOST-RESOURCE-ORCHESTRATION-AUDIT-2026-09-05-BRIEF.md`). One task for each device link stays.
- **No rewrite and no common base class.** `BLE-TRANSPORT-REDESIGN-2026-09-10-BRIEF.md` §3 refuses a rewrite. The ring asks and the others send, so one loop for all would hide a real difference.
- **No split of the service.** The owner ruled that one `tepna-capture.service` stays.
- **No lock for each radio yet.** It could help more than U1. I have no measurement of two connects at one time on this box. P3 asks that.

Prior work that this brief extends: `CONNECT-LOCK-DUTY-CYCLE-2026-08-09-BRIEF.md` put the presence check before the clock synchronisation, but not before the connect of a runner. `BLE-TRANSPORT-REDESIGN-2026-09-10-BRIEF.md` §1.5 counts at `_connect`, but the ring does not use `_connect`.

## 6 · Deeper probes

P1 to P5 wait for the owner's word. P1 and P3 need worn sensors and a stop of the daemon in the day. P2, P4 and P5 need one root command, and P6 to P8 need nothing from the owner.

**Correction, 2026-12-25:** this table said that P2, P4 and P5 each need a code change and a deploy. They do not. Each scan and connect of the daemon is a call on the system bus, so one passive record gives all three. The scripts are in `capture-host/`: `probe_find_time.py` (P1), `probe_two_radios.py` (P3) and `probe_bluez_calls.py` (P2, P4, P5). They have their own PR. No probe ran yet.

| Key | Question | Method | Needs |
|---|---|---|---|
| P1 | How fast does a worn sensor answer a scan? | 20 scans for each sensor, worn and not linked; record the time to the first answer. Report the slowest, not the mean. | sensors worn in the day; a scan on the box; no night in progress |
| P2 | How long does a sensor wait for the lock? | Compare the planned time of each retry with the connect call, over 3 nights or more. This is an upper limit of the lock wait, and it leaves out the O2Ring. | a passive bus record; root for the monitor |
| P3 | Can two connects on two radios run at the same time? | Two sensors on two radios, 20 pairs, against 20 single connects. | worn sensors; two radios; a stop of the daemon in the day |
| P4 | Why do offline operations of the H10 fail? 17 of 406 worked; 307 ended by the limit. The Verity gives 104 of 404. | Read the scan and the connect before each offline operation from the same record. | the same record |
| P5 | Is D2 a true collision? | Read the start and the end of each scan and connect from the same record. Compare overlaps with errors, and with the same data moved in time. | the same record |
| P6 | Does the write chip light for each sensor? | Refuse a write in a test, with a synthetic device. | nothing on the box; it belongs in U2 |
| P7 | Is a silence limit of 20 s right for the Muse? | From the arrival sidecars, give the distribution of gaps between frames, for each device. | a read of the sidecars; counts only |
| P8 | Which link drops does the 25 s row step hide? | Compare `LINK.csv` with the journal's disconnect lines for 5 nights. | a read only |

P7 and P8 run in the day, after the night's recording ends.

## 7 · Limits of this study

- The window is 15 days of one box, one person and one unit of each sensor.
- D2 rests on a match in time. About half of the Muse errors have no explanation.
- The lock share assumes 30 s for each connect that ended by the limit.
- The study did not read how the spool pull of the CPAP recovers from a fault.
- A warning line is not always one event, because the Polar and ring runners thin their lines.

## 8 · Done when

- [ ] U1 to U6 are each built or refused with a reason.
- [ ] The guard test is green for each live runner, and a planted absent duty makes it red.
- [ ] The counter of U4 gives the share of the lock before and after U1.
- [ ] The owner has answered on U7 and on P1 to P5.
