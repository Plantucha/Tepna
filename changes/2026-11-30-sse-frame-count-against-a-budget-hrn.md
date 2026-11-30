<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->
---
bump: patch
type: fixed
---

The live-stream test of the installer's SSE check now counts frames against a budget the test sets,
and not against a wall clock. `deploy/sse-frames.sh` does not change.

`test_a_live_stream_is_counted_and_not_reported_as_zero` drove a fixture that paced itself at 50
frames a second, inside a 0.3 s window, and asked for 5 frames or more. That count therefore rode on
15 server wake-ups AND on curl's connect, inside one 0.3 s budget, so a loaded runner shrank it: CI
run 46364070731 on #6280 counted 2 frames of about 15, and the red held the stale-bundle regen for
more than three hours.

A new `/burst` endpoint writes exactly 15 frames with no sleep between them, and then holds the
connection open with keepalive comments. The test asks for the exact count, and the window covers
only curl's connect. The stream still never ends, because that is the condition this test
reproduces: curl exits 28 on every good run, and the original inline `|| N=0` turned that exit into
a permanent zero. `test_the_count_scales_with_the_window` keeps the paced fixture, because a rate is
what it measures.
