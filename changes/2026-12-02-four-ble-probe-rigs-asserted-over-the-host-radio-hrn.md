---
bump: patch
type: fixed
brief: none
---

Four capture-host test files asserted over the box that ran them (Tern batch 30 rows coverage_100-1, capture_runners-1 and adapter_hci-2, board #11115).

Each rig stubbed some of the probes the adapter watchdog sends to a radio, then reached the next one for real. The build rig lists no controller and the capture box lists four, so the two hosts can take different branches through the same test.

A pytest plugin measured it. It wrapped `capture.list_adapters`, `capture._adapter_responds`, `capture._adapter_is_up`, `bonding._btctl`, `bonding.bluez_address` and `link_rssi.dbus_hci`, and it recorded every call a test did not stub. Over the four files, 36 tests reached a real host seam before this change and 6 after. All six remaining ones are the readers' own tests, and each stubs `asyncio.create_subprocess_exec` under the reader.

`_wedge_rig` in `test_capture_coverage_100.py` gained the three absent answers as parameters. `test_capture_runners.py` gained one autouse fixture for the three readers no test in it examines. `_watchdog_rig` in `test_adapter_hci.py` no longer opens a real bluetoothctl session. `test_bluez_wedge_wire.py` gained `_healthy_pin`, which answers all four probes for `_wire` and for the three tests that build their own rig.

That last one closes residue row `2026-12-01-bluez-wedge-bound-test-depends-on-test-order`, whose cause the row recorded as UNDETERMINED. With `_healthy_pin` removed by hand, the named test fails with the row's own message, `spent 1 restarts against a budget of 2`, and the log shows the failover branch the row quotes.
