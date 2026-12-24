---
bump: patch
type: fixed
brief: none
---

capture-host: three small repairs from two module reads.

- `ble_series` reads a device name with spaces. Each name of `config.example.yaml` has a space, so the
  backoff card said that the journal had no rate. The rate and the reason are each read from one whole
  part of the line.
- `seal_audit` names an audit directory that it cannot list as `is unreadable`. It keeps the stored
  entries, audits the outbox, and gives UNKNOWN. Before, the run raised and wrote no verdict. An outbox
  that it cannot list gives NOT_RUN with that reason. The result has a new key, `unreadable_dirs`.
- `storage_targets.mount_unit` escapes the unit file name by the rule of `systemd-escape --path`, so a
  mountpoint with `+`, `@`, `~` or `%` gets the name that systemd reads. The tool writes a `%` in
  `What=`, `Where=` and `Options=` as `%%`.
