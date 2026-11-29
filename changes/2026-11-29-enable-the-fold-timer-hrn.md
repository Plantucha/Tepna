<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->
---
bump: patch
type: added
brief: VIGIL-SELF-SUSTAINED-FOLDING-2026-09-01-BRIEF.md
---

`capture-host/deploy/enable-fold-timer.sh` arms the self-sustained fold on the capture box. The owner
runs it; the script restarts nothing and touches no capture unit.

A read-only measurement of vigil on 2026-11-29 found the deploy already complete and one step absent.
Both unit files landed in `/etc/systemd/system` on 2026-10-18 and carry the repo's exact bytes, the
live capture daemon answers `OOMScoreAdjust=-500`, and `node` v22.22.1 sits on the box — which retires
the Node blocker that three stamps in the brief still name. But `systemctl is-enabled
tepna-fold.timer` answers `disabled` and `journalctl -u tepna-fold` holds no entry, so the box folded
nothing in the six weeks since the files arrived.

The script pre-flights the captures directory, the fold tool, the wrapper and the runtime, and names
whichever one is absent instead of arming a timer that would fire daily and fold nothing. It installs
the units from the repo when the installed copies drift. It enables the TIMER and never the oneshot
service, because starting the service folds the whole corpus on the spot.

One subtlety earns the default: the timer carries `Persistent=true`, so starting it after the day's
10:00 replays the missed firing at once — a 72-night first fold in the evening, running into the hours
when the night's capture begins. The script therefore pre-dates the timer's own stamp file, so systemd
reads today as served and fires for the first time in the 10:00 dead zone the brief asks for.
`--fold-now` leaves the stamp alone and takes the catch-up deliberately.

`capture-host/tests/test_fold_unit.py` runs the script for real against a fake box: the unit directory,
the stamp, `/opt/tepna` and the captures tree move under a temporary directory, and `systemctl` is
stubbed, so the tests read what the script writes and calls rather than what its comments promise.
