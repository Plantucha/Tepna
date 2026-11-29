<!-- SPDX-License-Identifier: Apache-2.0 -->
---
bump: minor
type: added
nodes: [capture-host]
---

The morning night check moved off the capture box into `capture-host/nightcheck.py`, under the
capture-host gate, with synthetic fixtures (NIGHTCHECK-2026-11-01-BRIEF §5 open item 1). The nine
criteria of §2 did not change. Every check is now a pure function over already-read input, so 125
tests cover it at 100 % statement and branch, and `--sample-json` emits a valid object without a
corpus for the verdict-adoption gate to run on every push.

The box emitted three verdict shapes the contract refuses, nightly for a month, because nothing
read the objects back: `producedBy.commit: null` with no `commitReason` on all nine, `direction: "lt"`
on checks 2 and 9, and a null `result` on a `NOT_RUN`. Check 1 also published a denominator in FILES
beside a criterion whose threshold is in DEVICES, so a night with two sidecars for one Polar device
and none for the other read `2 of 2`; it counts devices now, and a config with no Polar device reads
NOT_APPLICABLE instead of a PASS over nothing.

On the real 2026-11-01 night the port reproduces the box script exactly for the five journal-driven
checks, and matches the fixed rerun for check 8. Checks 1, 2 and 6 read a different population
because they select input by mtime, and the box rewrote the night's sidecars two days later — the
arithmetic is identical (the box script's own check-2 code over today's bytes gives the same
199113 / 18.988 the port does). §6.4 records that mtime selection, and this unit leaves it alone.

The diff-scoped mutation gate reported 130 blocking survivors over the new module, at 100 % statement
and branch coverage. New assertions now kill 126 of them, and the ledger holds 4 as equivalent —
falsy initialisers that only a truthiness test reads. Ten of the 130 dropped `encoding="utf-8"` from an
`open` call, a family this ledger carried as unkillable; a test that spies on `builtins.open` across a
whole run kills all ten. A subprocess test kills them too, and the gate cannot see that kill, because
it maps tests to functions by the trampoline hits recorded in the test process.

Nothing here touches the box copy or its 07:30 timer: a deploy on vigil needs the owner's word.
