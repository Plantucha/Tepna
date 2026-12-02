---
bump: patch
type: fixed
---

Three capture-host test files no longer read the host's journal. `audit_night` has six journalctl readers, and each binds `run=subprocess.run` when the module loads, so a monkeypatch of `subprocess.run` could not reach them. The tests named two or four readers, and `journalctl` ran for the rest. A new `no_host_journal` fixture supplies all six as nulls. A reader that a test names still wins. A new test file pins the fixture (Tern batch 30, rows loss_audit-1, probe_night-1, solid_night_inputs-1).
