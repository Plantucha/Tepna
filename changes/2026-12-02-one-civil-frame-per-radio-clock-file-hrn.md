---
bump: patch
type: fixed
brief: RADIO-DELAY-FLOOR-2026-11-03-BRIEF.md
---

The radio-clock collector now anchors one civil frame per file. The capture clock's prose now states the sign of the shift it absorbs. Tern batch 44 K4+K5, board #11266.

- `radioclock.run` held one `localstamp.CivilFrame` per RUN, and the service runs for days. A DST transition then moved the box's wall clock, and every later night kept the first night's offset. Those stamps sat an hour off the wall clock, and no sample stream joined them. Each file now anchors a frame on its own first row. A file takes its frame away when it closes.
- `main`'s `open_writer` took the file name from one `datetime.now()` call. It took the night folder from a second call, and the rows came from the frame. All three now come from the frame stamp of the file's first row. One read decides the folder, the name and the rows, so they cannot name different dates.
- The run telemetry gained `frames_anchored` and `frames_shifted_rows`. `main`'s summary line now names the newest frame's offset. It also names the rows that the collector rendered while the live zone disagreed. That count reached the returned dict and no log line before. Only a caller that kept the dict could read it.
- `localstamp.CivilFrame.peek` renders a stamp and counts no shifted row. The roll check uses it, because that render decides and no file keeps it. `civil` is `peek` plus the count, so one method renders every stamp.
- `radioclock.phone_ts` now requires its frame. The parameter took a default that read the LIVE zone, which is the rewinding path. A test pinned that default as the function's answer.
- `capture.absorbed_shift_sec` and two comments said the session runs "behind" civil time. At a fall-back the value is −3600, and the stamps run an hour AHEAD. The accessor now carries the sign rule: civil time is the stamp PLUS the value. A spring-forward absorbs +3600, so one direction word is wrong half the time. `_now()` now states that its answer can sit off civil time. A stamp that leaves the host takes `device_clock_now()`.

Ten new cases cover the change:

- One case drives a run across a DST transition and reads one frame per file.
- One case holds the file name and the night folder against the frame stamp.
- One case reads the summary line, and one reads its separator between two devices.
- One case proves that `peek` counts nothing.
- One case holds the default root against the value `night_dir` receives.
- One case puts a row 0.5 s past midnight, so the roll check reads the row's own second.
- One case ends a run with one retired shifted row and one live one.
- Two rewritten cases pass a frame to `phone_ts`.
