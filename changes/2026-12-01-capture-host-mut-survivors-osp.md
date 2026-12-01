---
bump: patch
type: changed
---

Twenty-five mutation survivors on five `capture-host` modules now die. I planted every one of them by
hand before I called the test a kill.

Shrike's `MUT-` sweep of 2026-12-01 read the five modules with the fewest direct test references
(`2026-12-01-MUT-capture-host-census.md`). The pattern it found is one pattern: the modules state their
*return value* under test and their *record* and their *seam arguments* under nothing.

- `probe_as11_clock.py` — `AS11CLOCK.csv` is the artifact a later night re-anchors from, and no test
  held a column of it. The new test fixes the host clock, reads one row back, and pins the UTC human
  stamp with its zone, the signed offset, the five arguments of `write`, the sidecar's path, the four
  arguments of `establish`, the session key into `cipher_factory`, the four arguments of `get_date_time`,
  and the poll interval. 8 plants, 8 red.
- `probe_as11_shadow.py` — all 12 survivors of the module changed an argument of a call whose fake
  accepts it and reads nothing. The fakes now read every argument they take: the key, the five arguments
  of `get_items` including `POLL_ITEMS` by identity, the writer's path, and the interval the detector
  debounces on. 5 plants, 5 red.
- `as11_cipher.py` — both survivors changed how the wrong-key refusal reads, and `match="32 bytes"` held
  only a fragment of it. The test now compares the whole sentence.
- `night_verdicts.py` — the sample seal could seal a NULL night and still read PASS. The seal's own
  filename carries the night and the box id, so one assertion on `evidence` plus `files`/`bytes` pins
  the night, the box, the outbox and the byte count. The new test also reads the NOT_RUN arm's gate name,
  criterion and provenance, compares the re-emit branch's printed paths, and compares the usage line on
  stderr.
- `mutation_swallow.py` — nothing read the attributed row's `key`, so the instrument could pair the right
  callee with the wrong survivor. The test now asserts the row's `key` and `arg`, and the `line` of a
  lambda-shaped fake.

No production file changes. `capture-host/check.sh` passes all eight steps with coverage at 100 %.
