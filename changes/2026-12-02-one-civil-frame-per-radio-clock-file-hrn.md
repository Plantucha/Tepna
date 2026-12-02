---
bump: patch
type: fixed
brief: RADIO-DELAY-FLOOR-2026-11-03
---

The radio-clock collector now anchors ONE CIVIL FRAME PER FILE, and the capture clock's prose states the sign of the shift it absorbs (Tern batch 44 K4+K5, board #11266).

- `radioclock.run` held one `localstamp.CivilFrame` per RUN, and the service runs for days. Every night after a DST transition, or after the zone was reconfigured, was rendered in the offset of the night the run began until the unit restarted — an hour from the box's own wall clock, and so joinable with no sample stream, because `capture._now()` re-anchors at every session. Each file now keeps a frame anchored on its own first row and takes it away when it closes. A resumed file can no longer hold two frames.
- `main`'s `open_writer` took the file name from one `datetime.now()` and its night folder from another, while the rows came from the frame. Both now come from the frame stamp of the file's first row, in one read, so the folder, the name and the rows cannot name different dates.
- The run telemetry gained `frames_anchored` and `frames_shifted_rows`, and `main`'s summary line now names the newest frame's offset and the rows rendered while the live zone disagreed with it. That count reached the returned dict and no log line before, so the one fact an operator needs about a transition night was readable only by a caller that kept the dict.
- `localstamp.CivilFrame.peek` renders without counting a shifted row, for a render that decides rather than one that is written: the roll check reads a row in the open file's frame, and a row that goes on to a new file never read an hour from the wall clock.
- `radioclock.phone_ts` requires its frame. The parameter was optional with the LIVE zone as its default — the rewinding path — and a test asserted that default as the function's answer.
- `capture.absorbed_shift_sec`, the `_civil_shift` comment and the `capture_absorbed_sec` column comment said the session is "behind" civil time. At a fall-back — the measured case — the value is −3600 and the stamps run an hour AHEAD. The accessor now carries the sign rule (civil time is the stamp PLUS the value) and both directions, because a spring-forward absorbs +3600 and the direction word is wrong half the time either way. `_now()` now has a contract that says its answer can be off civil time and that a stamp which leaves the host takes `device_clock_now()`.

Six new cases: one per file across a transition, the folder and the name against a row whose date is not today's, the summary line, `peek`'s count, and the two rewritten frame-less `phone_ts` assertions.
