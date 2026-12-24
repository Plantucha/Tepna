---
bump: patch
type: fixed
brief: none
---

capture-host: a radio that the kernel has and BlueZ does not list is now a fault with a repair.

- On 2026-12-24 a USB reset on the box left the pinned radio `UP RUNNING` with its correct address. The kernel had not finished its setup, so BlueZ never got it. No sensor could connect, and each probe read healthy.
- `tepna-btattach.sh` now asks the kernel if it announced the radio. If it did not, the unit ends with a failure, and systemd attaches the radio again after 10 s. `--check` names such a radio.
- The watchdog now asks BlueZ for the pinned radio on each poll. After `grace_checks` misses in a row it moves the sensors to a spare.
- That move obeys the switch and the limit of an absent pin.
- The watchdog no longer takes a spare that BlueZ does not list.
- An answer that cannot be read moves nothing.
