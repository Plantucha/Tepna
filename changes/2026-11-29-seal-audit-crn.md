<!-- Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0 -->
---
bump: minor
type: added
brief: CAPTURE-NIGHT-SEAL-2026-09-21-BRIEF.md
---

The capture box gets a nightly seal audit, `capture-host/seal_audit.py`, with its own unit and timer.

The audit re-verifies every sealed night in the outbox and in `seal.audit_dirs`. The box verifies
each seal once, when it writes it, and records its hash. If a seal still holds those bytes, one
streamed hash proves it. A seal whose bytes moved goes through the full reader, which names the
refusal kind. The log gets a line only when a seal's state changes. Each run writes one
`seal-audit` verdict.

Fix in the same change: when a seal still matched its night, the seal poller wrote that answer over
the record of the write. That record carries the seal's sha256. The poller asks the question about
every settled night every 600 s, so the record was lost within one tick. Now the record stays.
