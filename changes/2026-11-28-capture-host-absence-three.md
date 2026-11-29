<!-- SPDX-License-Identifier: Apache-2.0 -->
---
bump: patch
type: fixed
nodes: [suite]
brief: none
---
Stop three capture-host readers from reporting a failed look as a measured negative.

`link_guard.daemon_holds_link` returned `False` for a `systemctl` call that timed out or that systemd
refused, so a box nobody could ask reported a free BLE link, and `require_free_link` let the probe
start. It is tri-state now: an ABSENT `systemctl` keeps `False`, because no systemd means nothing on
the host can hold a link, and any other failure gives `None`, on which the guard refuses.
`probe_verity_survey` held a second copy of that predicate with the same defect, so it delegates
rather than carry a fix that can drift.

`nightarchive.uncovered_subtrees` returned `[]` for a directory it could not read, which is the value
a fully mirrored card gives. An unreadable path now appears with null counts and a named errno, and
an absent `captures/` stays `[]`.

`daemon_control.run` reported `restart_owed: False` for a helper that exited zero and printed
nothing. That case is `None`. The stale contrast comment in `adapter_hci` moves too.
