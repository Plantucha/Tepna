<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->
---
bump: patch
type: fixed
nodes: [suite]
brief: none
---
Return the measured half of WatchdogSec as the systemd heartbeat cadence, with no floor. The old 1.0 s floor answered with a constant where the unit had measured an interval out. Under a 2 s WatchdogSec that constant exceeded the safe half. At 1 s or less it reached the deadline itself, so the daemon pinged late on every cycle and systemd killed it. A WATCHDOG_USEC of zero now reads as no cadence, not as a one-second one. The heartbeat log line prints a sub-second period as itself, because the old format rounded 0.25 s to "every 0s".
