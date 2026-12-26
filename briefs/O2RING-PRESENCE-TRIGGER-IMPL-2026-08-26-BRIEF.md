<!--
  O2RING-PRESENCE-TRIGGER-IMPL-2026-08-26-BRIEF.md — Tepna
  Copyright 2026 Michal Planicka
  SPDX-License-Identifier: Apache-2.0
-->
**Status:** PROPOSED (**RE-STAMP 2026-12-26 (Plover, tree only):** #2711 gave `or_patterns` to the scans of the daemon only. The matrix tool built its own scanner without them until #7418 (2026-12-07). A run of the matrix before that day could not measure passive scanning. The two boxes stay open. · EARLIER: **RE-TRIAGED 2026-11-04 (Heron, box read-only; rule 0: "solid night cowear probe stage lab O2Ring presence trigger radio delay floor vigil coexistence brief status"): THE STATE IS UNCHANGED SINCE YESTERDAY, AND ITS COST IS NOW MEASURED.** Both boxes are still the same owner-authorized RF runs, and the presence scan is still default-OFF. What this triage adds is the price of that: `SOLID-NIGHT-2026-09-23`'s §3.2 refuses a night as UNKNOWN `no-wear or radio down — indistinguishable` when an expected device is absent with neither device-positive evidence nor a sibling witness, and a settled UNKNOWN RESETS the solid run. That family reset three of the nineteen nights since 2026-10-16 — 2026-10-23, 2026-10-29 and 2026-11-03 — and the run read empty on 2026-11-03 for exactly that reason. A presence scan that answers "the ring is powered and in range" is the third witness §3.2 lacks, so this brief's parked remainder is not idle debt: it bounds the fourteen-night exit of the programme brief. The sequencing is unchanged — the coexistence matrix first, and that stays the owner's. **RE-VERIFIED 2026-09-21 (Heron), read-only on the box: still two boxes, still on-box, and #2711 closed neither.** **RE-VERIFIED 2026-11-03 (Heron), box read-only: both boxes still open, and the upstream dependency has moved.** `/opt/tepna/capture-host/config.yaml` still carries 0 lines of `scan_coexistence_verified`, so the flag sits at its default OFF and no coexistence result has been recorded. It also carries 0 lines of `o2ring.presence_harvest.enabled`, and every one of the 102 `O2Ring presence scan` lines since 2026-10-20 reads `off — … absent -> defaults OFF`, so no presence scan has actually run in that window. What DID move is the BlueZ side that `VIGIL-COEXISTENCE-FOLLOWUPS-2026-08-16-BRIEF.md` owed in its step 2: `bluetoothd` now runs `--experimental` from a root drop-in written 2026-10-19 21:04. That removes the reason §2's matrix would have measured ACTIVE scanning, and it leaves both of this brief's boxes exactly where they were, because each needs an RF run on the production box during capture — owner-authorized, not a read. Wren's #2711 made the passive scan send the `or_patterns` BlueZ requires — a precondition for §2's matrix, not the matrix. The deployed config at `/opt/tepna/capture-host/config.yaml` carries **0 lines** of `scan_coexistence_verified`, so the flag is at its default OFF and no coexistence result has been recorded; §25's A–O acceptance has no observed-timestamp run either. Both are active RF operations on the production box during capture — owner-authorized, not a read. **core BUILT, remainder BOX-blocked — verified 2026-09-11 (Osprey): 6 of 8 Done-when boxes ticked, and the two open ones are both on-box runs, not code.** Verified in the TREE rather than from this brief's prose: `capture-host/oxy_presence.py` exists and `capture.py` references presence at 75 sites, so the PRESENCE axis, its trigger into the existing transaction, the default-OFF gating and the deadline injection are all present. Remaining: §2's coexistence matrix and §25's A–O acceptance, both requiring the box with observed timestamps — owner-authorized, and Wren/Heron's lane, not a rig session's. Nothing here is pickup-able by a repo coder.) · (parked 2026-09-02 — the module is built, armed and gate-backed (41 assertions, six planted controls). Two items remain and both need the box on the owner's bench: §2's BLE coexistence matrix, which is what earns `scan_coexistence_verified` (the gate exists — `oxy_presence.py:256`, refusal at `capture.py:7355` — only the measurement is missing), and §25's A–O acceptance run with observed timestamps. Confirmed on the box today: no `presence_harvest` or `scan_coexistence` key exists in its config, so presence is default-OFF and the matrix has not been run. **Owner:** owner (box session) · **Next step:** the coexistence matrix, which also unblocks the parent charter's identical item. **DRAIN 2026-09-20 (Wren, box):** keys still absent, observer still off (`presence scan: off — o2ring.presence_harvest.enabled absent` at the 07:06 start today). Two things the next step must know: (1) the observer's passive scan (`capture.py:9796`) shares `_O2_PASSIVE_SCAN` with `_connect_scan`, and that request is refused by vigil's BlueZ without `or_patterns` — the observer's own downgrade line (`:9801`) has never fired only because the observer has never started; when it does, every window will be ACTIVE (residue `2026-09-20-o2ring-passive-scan-needs-or-patterns`); (2) a precision on that residue's count: the 174 downgrade lines since 09-05 are one per DAEMON PROCESS (174 distinct PIDs = the deploy-driven restart count, ~11.6/day, all clean systemd stops), because the flag is per-process and re-learns the refusal on the first connect scan of every process — not 174 scan windows. Harmless per se; it means no process ever remembers the refusal.) · **Created:** 2026-08-26

# The O2Ring presence trigger — §36's map, built as a DELTA

## 1 · Why this is a delta and not an inventory

The charter's §1 says *"First identify what already exists and what is actually missing"*, and §36
asks for a five-column implementation map before any code. Building that map from scratch would have
re-derived a **1437-line, IN-PROGRESS, owner-issued** document — `OXYII-DAT-AUTO-HARVEST-REFINEMENT`
— which already carries its own §1 architecture map and, more dangerously, **rulings**. Its own
opening warning names the risk exactly:

> *"'demote the poller' is not a proposal. It is a shipped decision. Writing this brief as though the
> trigger were missing would be the stale-capability error the house keeps re-finding."*

The owner ruled the relationship **EXTENDS** (2026-08-26). So the two rulings below **stand unchanged** and
nothing here amends them: the end-of-recording wait is `run_status` **3 → 1**, and the close-triggered
pull scope is **`which=latest`**.

## 2 · §36 THE MAP

### 2a · EXISTING → REUSED UNCHANGED

| component | what it already does | charter § |
|---|---|---|
| `oxy_lifecycle.OxyState` + `LEGAL_TRANSITIONS` | the **LINK** axis | §3 |
| `oxy_lifecycle.OxyRecState` + `REC_LEGAL_TRANSITIONS` | the **RECORDING** axis, independent of the link | §3, §7 |
| `oxy_transfer.flush_gate` | WAIT / PULL / ABANDON on `run_status` 3→2→1, deadline checked first | §9 |
| `oxy_transfer.close_harvest_decision`, `CLOSE_PULL_SCOPE` | the close decision; scope derived from trigger, never configured | §10 |
| `oxy_transfer.pull_deadline`, `GUARD_BAND_S`, `Deadline` | the abort deadline on a **monotonic** clock | §12, §23 |
| `oxy_inventory` DISCOVERED→COMMITTED, `identity()`, `reconcile()` | the transactional ledger + idempotency | §14, §16, §27 |
| `acq_evidence_o2ring.assemble_dat` | acquisition evidence | §30 |
| `capture.charger_pull_due` / `notworn_pull_due` | the two shipped event triggers | §17 |
| `capture.autopull_arming` | default-OFF arming that always states its reason | §20, §21 |
| `capture.adapter_kw()` | adapter identity by **MAC → current `hciN`**, resolved at use time | §22 |
| `pull_oxyii_session` | **the** downloader — presence never gains a second one | §14 |

**We modified nothing in this table.** §36: *"Do NOT rewrite working Tepna code for stylistic reasons."*

### 2b · EXISTING → ADAPTED (two lines, both additive)

| component | change | why |
|---|---|---|
| `capture.pull_scope_for` | added `"presence" → "latest"` | see §3 below — this is a **correctness** edit, not a preference |
| `capture.charger_pull_poller` | a third `by_*` term + presence on the arming line | §14 — a new **trigger** on the existing dispatch |

### 2c · NEW → AND WHY IT IS NECESSARY

| component | why it could not be reused |
|---|---|
| `oxy_presence.OxyPresState` (**PRESENCE** axis) | the charter's §3 names **three** concepts; only two existed. ⚠️ `OxyState.NOT_SEEN` reads like absence and is a **LINK** state — deriving presence from it is the conflation §3 forbids |
| `oxy_presence.observe` + `is_expected_ring` | §5 debounce / gap tolerance / identity — no advertisement source existed at all (`AdvertisementData`, `detection_callback`: absent fleet-wide) |
| `oxy_presence.probe_justified` | §6/§11 — nothing decided *whether opening a link is justified*; the existing triggers assume the link |
| `oxy_presence.connection_plan` | §11/§12 — what happens **inside** one link. Binds the existing deadline **by injection**, so a second implementation is structurally impossible |
| `oxy_presence.arming` + `COEXISTENCE_KEY` | §20/§21 — *enabled* and *armed* must be separable while §2 is unrun |
| `capture.presence_fold` / `_presence_scan_loop` / `_maybe_start_presence_scan` | the observer shell |

### 2d · TESTS

**Reused:** the whole existing `oxy_transfer` / `oxy_lifecycle` / `oxy_inventory` suites — untouched,
and `connection_plan` is tested against the **real** `pull_deadline` and `flush_gate`, not fakes.
**New — 41 assertions**, `tests/test_oxy_presence.py` + `tests/test_presence_wire.py`, each named for
the failure it catches. Six planted controls verified by re-applying the defect.

## 3 · The one correctness edit, and the ruling it did NOT amend

`pull_scope_for`'s fall-through is `else "all"`, and `test_an_UNKNOWN_trigger_sweeps_rather_than_
narrowing` rules that this is **deliberate**: a narrow pull that misses a session loses data, a wide
one merely costs link time. **That ruling stands.**

It answers **data loss**. It says nothing about whether the pull **fits**. A presence-triggered pull
races the same closing window a doff does — the ring advertised, so it is awake on its post-session
tail — and §14b measured `which=all` at p90 **69.4 s** against a window it cannot make, versus
`latest` at p90 **31.1 s**. So the rule this adds is narrow: **a trigger that races a closing window
must name itself in the scope table rather than inherit.** Two orthogonal rules, both live.

## 4 · What is DELIBERATELY not done, and cannot be tonight

- 🔴 **§2's passive-scan coexistence matrix — NOT RUN.** The box is in DC. §2 forbids assuming a
  second BLE operation is harmless while O2Ring / CPAP / H10 / Verity may be acquiring, so **the code
  ships and the radio stays cold**: `scan_coexistence_verified` is a separate config key, default
  false, and the observer refuses to start without it. Arming it is a *measurement*, not an edit.
- **§25's A–O physical acceptance run — NOT RUN**, same reason. Those §34 checkboxes stay open.
- §19's T-chain witness telemetry and §35's full state machine are the next increment.

**Neither absence is papered over.** "Done by morning" means the deviceless system is complete and
gated; the permission to transmit is owed to a measurement nobody could take tonight.

## 5 · Standing ruling elevated out of this work

**BLE device identity on this host is ADDRESS-ONLY — never local-name matching, on any device path,
present or future.** A BLE local name is unauthenticated and attacker-controlled, so a name match
lets any device in range summon a GATT connection from this host and spend the shared radio's budget.
Recorded in `oxy_presence.py`'s docstring so the code defends itself.

## Done when

- [x] The PRESENCE axis exists, independent, with a disjoint vocabulary (gate-asserted).
- [x] Presence feeds the **existing** transaction as a trigger; no second downloader.
- [x] Default OFF, never inherited; enabled-vs-armed both reported.
- [x] Deadlines monotonic; the existing `pull_deadline` bound by injection.
- [x] 41 assertions, 100 % stmt+branch on the new module, six planted controls.
- [ ] §2's coexistence matrix run on the box → `scan_coexistence_verified` earned. **Thursday.**
- [ ] §25's A–O acceptance run with observed timestamps. **Thursday.**
- [x] §19's T-chain witness telemetry. **Stale-unchecked — SHIPPED in 90fea439 (#1846): `oxy_presence.witness_chain()`/`witness_summary()` over the 10-link `WITNESS_LINKS`, wired at `capture.py` `_presence_scan_loop`, tests `test_oxy_presence.py:149-183`. Verified 2026-09-02.**
