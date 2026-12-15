#!/usr/bin/env python3
# tepna-capture — tools/find_unwired.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""Find machinery that exists, is tested, and is connected to NOTHING. Seconds, no suite run.

THE CLASS. This suite's documented failure mode is *a check that reports success about something it
never examined*. This finds its sibling: **a check that examines correctly and reports to nobody.** No
CI job can see it, because every instance has passing tests — the tests call the function directly, and
that direct call is exactly the wiring production lacks. Five instances were found by hand on
2026-08-14 (CAPTURE-HOST-UNWIRED-MACHINERY brief), three more shipped the same day:

  · the charging veto      — correct, 24 green assertions, unreachable from the live path   (#1245)
  · the Deploy button      — green 12-minute gate, failed on the first real press    (#1244 → #1249)
  · `clock_uncorrectable`  — set, retracted, 7 tests, read by nothing                       (#1254)

⚠️ ADVISORY, NEVER A HARD GATE, and the allowlist is why. A declarative constant (`PMD_SERVICE`), a
CLI-only entry point, a protocol builder used solely by `probe_*.py` — all are legitimately "unused" by
this scan's definition. A gate that fails on those trains people to silence it, which is the same
failure one level up. Exit is always 0; the report is the product.

⚠️ TWO SCAN DRAFTS WERE WRONG BEFORE THIS ONE, both in ways that produced confident nonsense:

  1. Matching `name(` MISSES CALLBACK REFERENCES. `to_thread(diskguard.prune_old_nights, …)` passes the
     function without parentheses, so retention and night-archiving both read as dead when both are
     wired into the daemon. Scan 2 therefore matches the BARE NAME.
  2. Regexing `_set(name, key=…)` out of source text catches kwargs of NESTED calls — `timespec` is an
     argument to `isoformat`, not a status key — and misses keys whose quoting the pattern did not
     anticipate (`tool` was reported orphaned while `webmon` and the monitor both read it). Scan 1 there-
     fore walks the AST and takes only the keywords of the `_set` call itself.

  3. And covering ONE publication shape while reporting an unqualified "0 unexplained" (2026-09-01):
     scan 1 saw only `_set(name, key=…)` — the per-DEVICE shape — so top-level `STATUS["k"] = …`
     publications were invisible, and `STATUS["radio_distress"]` (computed nightly, read by nothing,
     #2031) then `STATUS["radio_switches"]` sailed past a green gate. `top_status_keys` closes the
     shape, and the report now prints WHICH shapes were enumerated with their counts, so the zero
     carries its filter.

Usage:
    python3 tools/find_unwired.py            # report (always exits 0)
    python3 tools/find_unwired.py --json     # machine-readable
    python3 tools/find_unwired.py --check    # exit 1 on anything unexplained (run by check.sh)
    python3 tools/find_unwired.py --check --verdict-out PATH   # …and write ONE tepna.verdict/1 beside it
    python3 tools/find_unwired.py --verdict-sample             # the adoption gate's object (synthetic)
"""

from __future__ import annotations

import ast
import json
import io
import os
import re
import sys
import tokenize
from collections import Counter

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

sys.path.insert(0, HERE)
import verdict as VD  # noqa: E402

# ── THE INTERPRETER FLOOR, AND WHY A GATE HAS ONE (residue 2026-09-25-find-unwired-verdict-depends-
# on-the-interpreter-version) ───────────────────────────────────────────────────────────────────
# `_code_only` builds the consumer corpus by dropping every `tokenize.STRING` token. Before PEP 701
# (Python 3.12) an f-string is ONE such token, so `cpap_spool.py`'s only non-test call —
# `f"{compact_cursor(cursor_in)}-…"` — vanished with the string it sits in, and the function read as
# test-only. Measured 2026-09-25: the same tree scored `2 unexplained` under 3.11 and `0` under 3.13
# (CI). A verdict that flips with the interpreter, below a floor nothing stated, is a report about a
# corpus the tool never saw. So the floor is stated HERE, where the tokenizer dependency lives, and
# `main()` REFUSES below it — exit 2, the tool-wide "could not examine" code — rather than reporting.
# `capture-host/pyproject.toml` has no `[project]` table to carry `requires-python`, so this constant
# is the one declaration; CI's matrix (3.12, 3.13 — the box) is the other reading of the same floor.
PY_FLOOR = (3, 12)


def interpreter_floor_reason(version_info) -> "str | None":
    """None when `version_info` (a `sys.version_info`-shaped tuple) meets PY_FLOOR; else the reason
    a run under it must refuse. PURE, so the refusal can be exercised on any interpreter."""
    if tuple(version_info[:2]) >= PY_FLOOR:
        return None
    return (
        "Python %d.%d is below this tool's floor of %d.%d: before PEP 701 the tokenizer hands "
        "an f-string over as ONE string token, so a call made inside one is stripped from the "
        "consumer corpus and reads as an orphan (measured: 2 false orphans under 3.11, 0 under "
        "3.13). Run it under CI's interpreter (3.12+)." % (version_info[0], version_info[1], PY_FLOOR[0], PY_FLOOR[1])
    )


# Modules that CONSUME device status. A key published by capture.py and named in none of these reaches
# no operator, no alert and no report — which is the whole finding.
CONSUMERS = (
    "webmon.py",
    "alerts.py",
    "nightqc.py",
    "timeline.py",
    "telemetry.py",
    "diskguard.py",
    "cpap_harvest.py",
    "monitor.html",
)

# Known-intentional, with the reason. Anything here is reported as ALLOWED rather than silently dropped:
# a suppression you cannot see is how the next real finding gets hidden behind a stale entry.
ALLOW_KEYS = {
    # ── Found 2026-09-02, the first run after `_comments_only` stopped counting prose as a consumer.
    #    Both are REAL orphans, not intentional publications, and they are listed here to keep the
    #    gate green-because-explained rather than green-because-blind while they are routed. Each
    #    names what retires it; if that condition is met and the entry stays, the stale-suppression
    #    scan below will say so.
    # ── top-level shape (STATUS[key]= / setdefault) — covered since 2026-09-01 ──────────────────────
    # `heartbeat_ms` left this list 2026-10-12: monitor.html's Tonight (QC) tile reads it as the box clock.
    "instance": "read by `status_union.read_instance` — the §3.6 merge layer of PER-DEVICE-ADAPTER-PINNING, "
    "itself in ALLOW_MODULES as PENDING with the absent half named there. ⚠️ THE PREVIOUS REASON HERE "
    "said the PRODUCER was the absent half, and that was wrong: `capture.status_path` names "
    "status.<instance>.json today. The absent half is the CONSUMER. This is the identity field "
    "status_union folds N instances by. When that brief lands or is retired, this entry goes with it",
    "devcaps": "BLE-TRANSPORT-REDESIGN §1.3 per-unit capability record (devcaps.snapshot). The record "
    "has a real PRODUCER (the hr-flags-bit2 measurement in run_polar writes both arms per "
    "address) and persists across restarts, and status.json is where an operator reads it. "
    "⚠️ What it does NOT yet have is a CAPABILITY BRANCH consuming it — §1.3 done-when 1 is "
    "OPEN, deliberately and not by oversight: the one true per-unit capability in the daemon, "
    "`_has_contact_bit`, is a SESSION fact ('have we seen the bit this session'), not a "
    "capability, so seeding it from the record would coerce an unmeasured None into False — "
    "the exact defect devcaps.get refuses. Converting a branch needs a capability whose "
    "absence can be PROBED on demand, which `is_polar`-gated clock-sync would be once a "
    "clock-sync probe exists. Residue 2026-09-16-devcaps-has-no-branch-consumer",
    "mem": "daemon-RSS part A (RSS, glibc's main-arena accounting, the across-arena totals and the gc "
    "counters). The SERIES is the journal line `mem: VmRSS …`, written by mem_log_line at "
    "the mem.log_sec cadence, and the series is what the question needs — status.json is rewritten "
    "tick, so it answers 'what is it now' and never 'how did it get there'. This STATUS copy is "
    "the live snapshot an operator and the heap-probe sampler read on the box, as for `ble`. The "
    "MONITOR DRAWS THE SERIES from the journal, not from this key: mem_series reads the lines "
    "per daemon PID, /api/memory serves them and monitor.html's Storage view plots the levels "
    "(residue 2026-10-13-daemon-mem-block-not-drawn)",
    "cpap_wedge": "the DURABLE record is the on-disk WEDGEFIRE journal (_wedge_fire_record), written "
    "at the same site — this STATUS copy is the live snapshot for a monitor draw that "
    "is a tracked follow-up (bluez_wedge.py's own comment names the journal as the "
    "outcome channel precisely because status.json snapshots cannot be one)",
}
# Fields the API publishes that the monitor does not draw — either for a consumer OTHER than the monitor,
# or a monitor draw that is PENDING and tracked. `/api/state` is not the monitor's private channel — but
# "something else reads it" / "a draw is coming" must be STATED, not assumed. An entry here without a
# real follow-up is exactly the stale suppression this file warns against, so the tracker is load-bearing.
ALLOW_RENDERED: dict = {}

# Handlers defined in monitor.html that nothing calls. Same rule, same reason.
ALLOW_JS: dict = {}

# SCAN 6's allowlist: modules nothing imports. Keyed by MODULE, not by function — the whole point is
# that the module is unreachable, so exempting it function-by-function would restate the bug.
# ⚠️ IN THE STALENESS SCAN SINCE 2026-11-04, and for six weeks it was not: this list alone was absent
# from scan 5's table, so an entry here could stop excusing anything and the gate stayed green and
# silent. Two of five entries were in that state when the row was logged.
ALLOW_MODULES = {
    "status_union": (
        "the §3.6 merge layer of PER-DEVICE-ADAPTER-PINNING-2026-08-26-BRIEF. PENDING, and the half it "
        "waits on is the CONSUMER. ⚠️ THE PREVIOUS REASON WAS WRONG ABOUT WHICH HALF: it named the "
        "WRITER of the per-instance status.<instance>.json as the absent one, and promised to retire "
        "once that writer landed. The writer had landed before the entry was written — "
        "`capture.status_path` names "
        "status.<instance>.json for a split instance, `capture.apply_instance` resolves the --instance "
        "flag capture.py declares. So the stated retirement condition could never fire. What IS absent: "
        "no file outside capture-host/tests/ imports this module, and capture-host/systemd/ holds no "
        "templated capture unit, so no box runs a second instance. RETIRE this entry when a daemon-path "
        "file imports `status_union.merge`; if that brief is abandoned, DELETE this module with the "
        "entry. Residue 2026-11-04-the-unwired-allowlist-waits-on-a-writer-that-already-ships"
    ),
    "adapter_ab": (
        "an offline A/B analysis tool, not daemon code — it answers 'which radio receives better' "
        "from real per-advertisement scans and is invoked by hand, which is why it has no importer "
        "and why tools/mutate.py SKIPs it. LIVE, not dead: it produced the three-adapter table in "
        "PER-DEVICE-ADAPTER-PINNING-2026-08-26-BRIEF §1. Its individual functions already carry the "
        "same reason in ALLOW_FUNCS; this entry says it at the module level, which is the level at "
        "which it is unreachable"
    ),
    "adapter_pool": (
        "swappability's per-device reassignment core. ASPIRATIONAL for the same architecture reason "
        "its individual functions already carry, narrowed by #7628: the pins ARE per device now, and "
        "device_adapter is the consumer shape this map wanted, but every pin comes from that device's "
        "STATIC adapter: key, so a RUNTIME {device: adapter} map still has nowhere to live. Kept for "
        "the design it encodes; DELETE with this entry if runtime reassignment is not taken up"
    ),
}

# scan 7 — a consumer whose callers hand it the same parameter by DIFFERENT provenances, and a human has
# read both sites and judged the divergence legitimate. Keyed by consumer name; the value is the reason.
# ⚠️ An entry here silences a partial-adoption finding, which is the class that reads as FINISHED rather
# than broken — so the reason must say which caller is right and why the other is not a gap.
# ⚠️ EMPTY SINCE 2026-12-07, and the entry it held is worth reading. `_num_signal` was excused here
# because `build_brp` and `build_pld` handed it differently-padded sample lists — the ONE false
# positive of 692 slots on 2026-09-20. The BRP builder now scales its own samples and calls
# `_dig_signal` directly, so `_num_signal` keeps one caller and scan 7 sees no divergence. The entry
# therefore excused nothing, and an entry that excuses nothing pre-silences the next finding that
# reuses the name. A private consumer never reaches this dict's staleness population, so no gate
# would have said so.
ALLOW_PROVENANCE: dict[str, str] = {}

ALLOW_FUNCS = {
    "precedence_table_md": "telemetry — CAPTURE-LOSS-PRECEDENCE-AUDIT R3's doc gate is its consumer: the "
    "worn-precedence test renders it and diffs the brief's §2a against the output, so a "
    "vote added in code without a brief line reds by name. A production caller would be "
    "the wrong wiring — this renders documentation, not a decision",
    "card_code_decode": "sealfmt — the read half of the card code pair whose write half (card_code_encode) "
    "tools/seal_vectors.py uses to print the test card. Its consumer is the Dex's code entry "
    "(phase C, browser) and the box's card re-display (phase B); the seal tests exercise both "
    "directions. Retire when either phase lands",
    # ── The stored raw-PPG command family (type 1, opcodes 0x06-0x09), added 2026-09-06 ────────────
    # BUILT AND DELIBERATELY UNDISPATCHED. These frames have never been sent to a ring: the first
    # probe is owner-authorised separately, and wiring them into the daemon to satisfy this scan
    # would be the gate causing the very thing it exists to prevent — code reaching hardware because
    # a checker wanted a caller.
    #
    # `ppg_file_list_frame` is NOT here: `pull_session.py --family ppg --list` prints the frame it
    # would send, which is a real consumer of exactly the one frame that touches nothing.
    #
    # RETIRES the moment the probe is authorised and a pull path calls them — at which point this
    # block should shrink to nothing rather than be edited. If the family is abandoned instead,
    # delete the functions with these entries.
    "ppg_file_start_frame": "stored raw-PPG family (0x07) — built, UNPROBED, not dispatched pending "
    "an owner-authorised first ring contact",
    "ppg_file_data_frame": "stored raw-PPG family (0x08) — same; retires with the authorised probe",
    "ppg_file_end_frame": "stored raw-PPG family (0x09) — same; retires with the authorised probe",
    "parse_ppg_file_header": "reads the stored raw-PPG file header; its only caller would be the "
    "pull path above, which cannot exist until the family is probed",
    # ── Swappability pure core (2026-08-30). ⚠️ THE ORIGINAL REASON HERE WAS WRONG AND IS CORRECTED.
    # It said the bluez hotplug watch "that calls them is unit 1's second half", implying these would
    # be discharged by wiring that watch. Tracing to the CONSUMER showed otherwise, twice over:
    #
    #   1. The headline requirement is ALREADY MET. `failover_target(pin, await list_adapters())`
    #      enumerates controllers at failover time, so a newly plugged radio already joins the pool.
    #      A watch would have been machinery for a capability that exists.
    #   2. These three return a PER-DEVICE `{device: adapter}` mapping, and the daemon held ONE pin:
    #      `ADAPTER` was a process global and `_set_active_adapter` repointed it for every device.
    #      ⚠️ NARROWED 2026-12-11: that reading is out of date. #7627 gave the daemon one MAC-to-`hciN`
    #      resolver, #7628 made all nine bond and connect sites ask `device_adapter(dev)`, and #7629
    #      publishes the pin per device. The consumer shape the mapping wanted therefore EXISTS, and it
    #      is `device_adapter` itself. What the daemon still lacks is a RUNTIME map: every pin comes
    #      from that device's own static `adapter:` key in config, and nothing stores an override a
    #      plug-in or an unplug could write.
    #
    # So they stay ASPIRATIONAL, for a NARROWER reason than before: correct, tested, and waiting on a
    # runtime override store rather than on the whole per-device architecture. Wiring them means giving
    # `device_adapter` a mutable per-device map to read ahead of the config key, and writing that map
    # from the plug-in and unplug paths. They are kept rather than deleted because the reasoning they
    # encode (sticky assignment; the idle-vs-loaded `movable` tie-break; never stranding a device on a
    # departed radio) is the expensive part and would have to be rediscovered. Validating a live
    # reassignment needs the capture box, so the call to wire them or delete them is the owner's.
    "apply_added": "adapter_pool — per-device reassignment on plug-in. ASPIRATIONAL, narrowed by #7628: the pins are per device now, but nothing stores a RUNTIME {device: adapter} override for a plug-in to write. Delete with its siblings if that never arrives",
    "apply_removed": "adapter_pool — per-device reassignment on unplug. ASPIRATIONAL, same reason as apply_added: device_adapter reads one STATIC config key per device, so a runtime {device: adapter} map still has nowhere to live",
    "rebalance_reason": "adapter_pool — the human-readable WHY behind a per-device reassignment. ASPIRATIONAL: it describes moves only a RUNTIME reassignment can make, and the daemon reassigns no device at runtime",
    "night_profile": "adapter_ab is an offline analysis tool, not daemon code",
    # ── SA2 writer + dictionary comparator (2026-09-04). PENDING, and the consumer is NAMED.
    # cpap_edf_writer.EdfSink writes BRP from the live BLE stream; the O2Ring produces 1 Hz SpO2
    # and pulse on the same nights, and SA2 is the ResMed container for exactly that. Nothing
    # wires the ring into the CPAP EDF tree YET, which is why these have no caller. They are not
    # speculative: the declarations they write were derived from 386 real SA2 files and are
    # checked against the card by tests/test_cpap_edf_sa2.py. RETIRE when an SA2 sink lands; if
    # the ring is never written into the CPAP tree, DELETE both with these entries.
    # ── Adapter-visibility log, WRITE half (2026-09-04). PENDING, and the consumer is NAMED.
    # The gate is exactly right about which two: read_records/visibility/format_visibility are
    # reachable through main(), the hand-invoked reporter, and these two are not — because nothing
    # WRITES the log yet. The periodic per-adapter scan that would call them belongs in the daemon,
    # and that touches production capture, which is an owner call. RETIRE when that scan lands; if
    # the daemon never collects, DELETE these with ble_visibility itself.
    "make_record": "ble_visibility — one scan round -> one record, carrying `devices_seen` so a rate is computable later. PENDING the daemon's periodic per-adapter scan; the reader half (main()) is live and hand-invoked today",
    "append_record": "ble_visibility — appends a record to the JSONL log. PENDING the same daemon scan as make_record; deliberately separate from it so the record format is testable without touching a file",
    "build_sa2": "cpap_edf — writes the ResMed SA2 oximetry container the AS11 leaves empty when no wired sensor is attached. PENDING an SA2 sink that feeds it from the O2Ring; delete with declaration_matches if that never lands",
    "device_start_from_host": "cpap_edf — the ONE boundary where an SA2 crosses from the host-stamped ring onto the AS11's device axis, so it lands beside its device-stamped BRP (Clock Contract §7/§12). Unwired for the SAME reason as build_sa2 above: no SA2 sink exists yet. It is deliberately NOT inlined into build_sa2 — the builder stays a pure encoder under declare-never-correct, and this refuses on an unmeasured offset rather than writing a well-formed file wrong by an unknown amount. RETIRE with build_sa2; if the ring is never written into the CPAP tree, delete all three together.",
    "declaration_matches": "cpap_edf — diffs a real file's signal block against the derived cpap_edf_dict. Used by the card test today; PENDING a runtime check that verifies a written EDF against the dictionary before it reaches the harvest tree",
    "compare": "adapter_ab analysis tool",
    "unattributable": "adapter_ab analysis tool",
    # ── investigated 2026-08-14 (brief §5). Each is CAPABILITY THAT EXISTS ELSEWHERE, not a gap. The
    # reason is recorded here so the next reader spends a line rather than an investigation — which is
    # the allowlist's whole job, and why every entry prints with its justification.
    # ── OxyII acquisition charter G2 (2026-08-23). The inventory ledger ships as a STANDALONE module
    # by design: charter §4 sequences G2 (the vocabulary) before G1 (the `_pull_once` wiring that
    # consumes it), the same shape the CPAP arm used. So these are not unwired-by-oversight, they are
    # unwired-by-schedule, and the entries come OUT when G1 lands rather than staying forever.
    # ⚠️ Deliberately NOT a module-wide exemption. `classify`, `reconcile`, `identity` and `current`
    # are the logic G1 must call, so if THOSE ever appear here it means the wiring regressed and the
    # gate should say so. Only the plumbing is listed.
    # G3's restart planner, same posture: standalone until G1 consumes the plan. `plan()` itself is
    # NOT listed — it is the entry point G1 must call, so if IT ever appears here the wiring regressed
    # and the gate should say so. Only the one-line trust accessor was fenced.
    # ── G1 HAS LANDED (2026-08-24). pull_session._pull_once now drives the ledger + restart plan, so the
    # G2/G3 plumbing that was "standalone until G1" — is_trusted · append_row · load_rows · make_row ·
    # sha256_bytes — is genuinely wired and its entries came OUT, exactly as the schedule above promised.
    # The cpap_spool P4 pair: `sync_spool`'s entry CAME OUT when the announced daemon wiring landed
    # (`capture._cpap_spool_loop`, CPAP-SPOOL-ACQUISITION Do-3). ⚠️ This tool does NOT report an
    # allowlist entry that has stopped matching — a wired function simply drops off the list, and its
    # suppression sits here inert. That is precisely the "suppression you cannot see" this file's
    # header warns about, so removing it is a MANUAL step at wiring time, not something the scan
    # reminds you to do. If you wire something, delete its line in the same commit.
    #
    # `last_committed_cursor` CAME OUT (WU9 step 2, 2026-12-12). The old note predicted that the Do-3
    # wiring would consume it and it did not: `sync_spool` derives its own cursor from the ledger
    # (`rows[-1]["committed_cursor"] if rows else epoch_start`), so no caller asked. The harvest chain
    # asks: `capture._cpap_spool_loop` records the committed address in `_CPAP_SPOOL_DONE["row"]`, so
    # the restart authority now has a daemon-path caller and needs no suppression.
    # ── SURFACED BY THE TOKENIZE FIX (2026-08-27), not newly written ───────────────────────────────
    # Each was ALREADY uncalled; the usage scan simply could not see it, because a mention of the name
    # in a comment or docstring counted as a call. They are suppressed here rather than wired or
    # deleted, and each reason states what would REMOVE the suppression — an entry that cannot say what
    # would retire it is debt wearing a justification.
    # ── cpap_inventory (the spool-as-inventory oracle) ────────────────────────────────────────────
    # `qc_field` and `journal_lines` were suppressed here while the pure half waited for its adapter.
    # Both suppressions are now SPENT — cpap_inventory_adapter consumes them — and the tool said so
    # ("the suppression is spent") before a human did, which is the entry-retirement rule working.
    #
    # `on_harvest_complete` was suppressed here too, on the narrower ground that the CALL SITE was
    # another session's to change. That condition named its own retirement — "the moment `on_complete=`
    # is passed at capture.py's cpap_poller" — and that moment has arrived, so the entry is gone rather
    # than left behind as a spent suppression describing a handover that has completed.
    "assemble_spool": "acq_evidence_cpap Phase B — the spool evidence assembler, honestly recorded as "
    "tested-not-witnessed; its consumer is the FIRST WITNESSED PULL (CPAP-SPOOL-"
    "ACQUISITION Do-1/Do-2), which needs the device. Retire this when that pull lands",
    "hdev": "allan.py — overlapping HADAMARD deviation (Baugh 1971 / Riley SP 1065). Its sibling `adev` "
    "IS wired (nightqc); hdev is the drift-tolerant variant, available for an analysis that has "
    "not yet needed it. Retire this when a caller quotes H-sigma, or delete if none ever does",
    "list_sessions": "oxy_transfer §2 — read-only 'what the ring says it has', committing to nothing. "
    "Fourth of the unit-2 family with pull_deadline/flush_gate/resume_target, all "
    "landed ahead of the async shell that drives them. Retires with that shell",
    "close_harvest_decision": "oxy_transfer §14 — composes pull_deadline + flush_gate into the "
    "close-triggered sequence; standalone until the async shell drives it. "
    "Deliberately landed ahead of that shell: the ORDERING is the design, and "
    "an ordering bug inside an await loop is nearly untestable — all four "
    "orderings are pinned here by mutation instead",
    "resume_target": "oxy_transfer §8b — which link state a finished held-link pull hands back to "
    "(contact at exit: worn → LIVE, unworn → IDLE_UNWORN); standalone until unit 2's "
    "orchestration calls it. Third of the trio with pull_deadline and flush_gate — the "
    "link table PERMITS both targets and deliberately does not choose, so the choosing "
    "lives here and is testable before a caller exists",
    # ⚠️ THE NAMED MODULE WAS WRONG. This read "pull_session.py already gates re-pulls … via
    # parse_trailer"; `pull_session.py` exists and contains NO `parse_trailer` at all. The gate is
    # `oxy_inventory.classify` (`if parse_trailer(data) is None: return PARTIAL, "not finalised: no
    # Format-A trailer sub-magic"`), with `oxy_transfer` reading the same trailer. The SUBSTANCE holds
    # — something does gate on finalisation, so this helper is genuinely redundant — but the reason
    # pointed a reader at a file that could not confirm it, which is the same named-thing error as the
    # SRP entries above. Measured 2026-08-30.
    # ── Encrypted-session guard (2026-09-02). PENDING, and the consumer is NAMED: the OxyII connect
    # path in capture.py, which is a different unit in a different lane and is reviewed separately.
    # Landed ahead of that caller deliberately, because the CLASSIFICATION is the design and it is
    # the part that was got wrong first: refusing on any reply to OP_AUTH — the obvious rule — would
    # have refused the connects that a real branch-2D010001 ring served four files over. That
    # distinction is derived from hardware behaviour and is pinned by tests here; a caller cannot
    # make it, it can only obey it.
    #
    # `classify_auth_reply` is WIRED (2026-09-07): capture.py's OxyII connect path reads the OP_AUTH
    # reply and acts on it, so its entry is gone. The probabilistic pair below is still unclaimed, and
    # the note that used to cover both now covers only them: if that wiring is never taken up, DELETE
    # the functions and this entry together — a refusal nothing reads is worse than no guard, because
    # it reads like protection.
    "sustained_ciphertext": "PENDING capture.py's OxyII live poll — the PRIMARY landed (#2312's "
    "successor wired classify_auth_reply at connect), and this probabilistic "
    "secondary is still unclaimed. `frame_looks_like_ciphertext` is its only "
    "caller and rides this row. The corroborator actually running today is "
    "aes_session_suspect (capture.py's GET_INFO branch), which is an inference "
    "from a firmware label rather than a reading of this session",
    "oxy_is_finalized": "redundant — `oxy_inventory.classify` already gates on finalisation via "
    "`parse_trailer` (and `oxy_transfer` reads the same trailer), which those "
    "callers need anyway for the device summary",
    "predict_step_split": "research helper from O2RING-FRAME-SAMPLE-LOCK-FOLLOWUPS §2, driven by its "
    "brief rather than by the daemon — same shape as blind_spots.analyze",
    "is_offline_cmd": "the READ half of a write/read pair whose write half IS used — `as_offline` sets "
    "the bit in probe_verity_offline and probe_verity_survey; nothing needs to ask "
    "the question back. Same shape as busy_with",
    "iter_packets": "ble_sniff's payload-only iteration, kept when summarise() moved to iter_records "
    "for the capture span (VIGIL-BLUETOOTH-ADAPTERS F2): the payload-bytes contract "
    "its tests pin and the shape a hand analysis reaches for when time is not the "
    "question. A one-line wrapper is cheaper than repointing every caller at tuple "
    "unpacking; DELETE with its tests if ble_sniff ever drops the payload-only view",
    # `start_key_exchange` / `confirm_key_exchange` (as11_link) LEFT this list 2026-09-05: their consumer
    # — as11_pair.py's connect → StartKeyExchange → prove → ConfirmKeyExchange → verify M2 → write
    # as11_creds.json orchestration, wired into the daemon as webmon's `cpap_pair` — now exists, so they
    # are reached by production code and the checker counts them wired. (They sat here 2026-08-30 →
    # 2026-09-05 as "foundation of an unbuilt feature", after a FALSE earlier reason claimed a pairing
    # probe used them; that history is in git, not re-narrated here.)
    "pull_spool": "as11_pull — SUPERSEDED, and retained as the protocol-level reference its tests pin. "
    "⚠️ THE PREVIOUS REASON WAS FALSE: it claimed the operator probe calls this, and "
    "code-uses measured ZERO. Production drives the spool through cpap_spool.sync_spool "
    "-> as11_pull.pull_spool_round, which adds the ledger/promote/cursor transaction this "
    "bare multi-round loop has no notion of; cpap_spool.py's own header records that it "
    "was built because this function was wired into nothing. Retire by deleting it (with "
    "its tests) once nobody wants a transaction-free reference driver — a decision, not a "
    "cleanup.",
    "build_pld": "CPAP EDF writer — constructs a bit-accurate PLD.edf (derived 2 s channels) from captured data",
    "build_eve": "CPAP EDF writer — constructs a bit-accurate EVE.edf (EDF+ event annotations) from captured data",
    # `classify_frame` WAS excused here as "wired by the P1+P3 ingestion touch next". That touch is
    # CPAP-ACQ-P3 W1: `as11_pull.stream` now calls it, so the suppression is SPENT and the entry is gone.
    # The scan that reds on a spent suppression is what made this edit non-optional rather than a tidy-up.
    # ── muse_athena decode helpers (2026-11-15, the native recorder). The recorder writes each frame
    #    VERBATIM and decodes only the battery; these four are the read half the EEGDex parser needs.
    #    Retire each entry when a parser or a daemon path calls it (MUSE-ATHENA-PROTOCOL brief §5 2b).
    "lost_between": "muse_athena — the frame-loss count between two counters, for a reader of the RAW file. The recorder stores raw frames by design, so the consumer is the "
    "EEGDex parser (MUSE-ATHENA-PROTOCOL brief §5 2b). Retire this when that parser or a daemon path calls it",
    "optics": "muse_athena — the optical channel unpack. The recorder stores raw frames by design, so the consumer is the "
    "EEGDex parser (MUSE-ATHENA-PROTOCOL brief §5 2b). Retire this when that parser or a daemon path calls it",
    "tick_seconds": "muse_athena — the device tick in seconds. The recorder stores raw frames by design, so the consumer is the "
    "EEGDex parser (MUSE-ATHENA-PROTOCOL brief §5 2b). Retire this when that parser or a daemon path calls it",
}


def _pyfiles(root: str) -> list[str]:
    """The modules to scan, from `root` — NOT from the module-level HERE.

    ⚠️ It read HERE at first, which made `scan(root)`'s parameter DECORATIVE: passing a different tree
    listed the live checkout's filenames and then tried to open them under the new root, so every
    synthetic-tree test died on FileNotFoundError. A parameter that is accepted and ignored is worse
    than one that does not exist — the caller believes it took effect."""
    out = []
    for name in sorted(os.listdir(root)):
        if name.endswith(".py") and not name.startswith("probe_"):
            out.append(name)
    return out


def _code_only(path: str) -> str:
    """A file's EXECUTABLE text — comments and string literals removed. PURE-ish (reads one file).

    🔴 WHY THIS EXISTS. The usage scan matches `\\bname\\b` over file text, so a function name written
    in a COMMENT counted as a call. That is not a corner case in this repo, which documents itself
    constantly and by name: measured 2026-08-27, **12 public functions were masked from the orphan
    scan by prose alone**, and the masking is SILENT — the function simply stops being reported.

    The demonstration that settled it: a tombstone comment added to `oxy_presence.py` earlier that day,
    written to explain why a duplicate had been deleted, named four `oxy_transfer` functions in passing.
    `resume_target`'s only mention outside its own module WAS that comment — so a comment written to be
    helpful switched the detector off for it. **A gate whose precision degrades as the repo documents
    itself better is mis-specified for this repo.**

    The worst case is not a missed orphan, it is a missed orphan whose ALLOWLIST ENTRY then reads as
    spent — because the stale-suppression scan asks "did this entry excuse anything?" and prose makes
    the answer no. Delete on that basis and the suppression for a genuinely unwired function is gone.

    ⚠️ Falls back to the RAW text on a tokenize failure, deliberately. A syntactically-broken file must
    not silently contribute NOTHING to the usage corpus — that would invent orphans across the whole
    repo from one bad parse. Over-counting uses (the old behaviour) is the safe direction here."""
    try:
        src = open(path, encoding="utf-8", errors="replace").read()
    except OSError:  # pragma: no cover - unreadable file; contributes nothing either way
        return ""
    if not path.endswith(".py"):
        return re.sub(r"#.*", "", src)  # shell: strip comments; it has no string-literal AST
    try:
        return " ".join(
            t.string
            for t in tokenize.generate_tokens(io.StringIO(src).readline)
            if t.type not in (tokenize.COMMENT, tokenize.STRING)
        )
    except (tokenize.TokenError, IndentationError, SyntaxError):
        return src  # see the docstring: fail toward OVER-counting uses


def _comments_only(path: str) -> str:
    """A file's text with COMMENTS removed and STRING LITERALS KEPT. For the CONSUMER corpus.

    🔴 WHY THIS IS NOT `_code_only`. The sibling above strips comments *and* string literals, which is
    right for the FUNCTION scan (a call is an identifier) and catastrophic for the KEY scan: a status
    key reaches its consumer AS A STRING — `status.get("radio_distress")` — so stripping literals makes
    every such key read as unwired. Measured 2026-09-02 before writing this: running `_code_only` over
    `webmon.py` removes `"radio_distress"` and `"host_clock"`, both live consumers. Using it here would
    have converted a gate that was blind to one defect into a gate that fabricates dozens.

    What the consumer corpus actually needs removed is PROSE. The defect this fixes: the corpus was raw
    text, so `\bautopull\b` matched a COMMENT in `monitor.html` — a comment whose content is the
    observation that `STATUS["autopull"]` reaches nobody. The gate's own evidence of the defect was
    what suppressed the finding.

    ⚠️ `//` is stripped only at the START of a line (after optional whitespace). Mid-line it is far more
    often a URL than a comment, and this file's doctrine is to fail toward OVER-counting uses: a missed
    strip costs a missed orphan, a wrong strip invents one."""
    try:
        src = open(path, encoding="utf-8", errors="replace").read()
    except OSError:  # pragma: no cover - unreadable file; contributes nothing either way
        return ""
    if path.endswith(".py"):
        try:
            return " ".join(
                t.string for t in tokenize.generate_tokens(io.StringIO(src).readline) if t.type != tokenize.COMMENT
            )
        except (tokenize.TokenError, IndentationError, SyntaxError):
            return src  # fail toward over-counting uses, as `_code_only` does
    src = re.sub(r"<!--.*?-->", " ", src, flags=re.S)  # HTML
    src = re.sub(r"/\*.*?\*/", " ", src, flags=re.S)  # JS/CSS block
    src = re.sub(r"(?m)^[ \t]*//.*$", " ", src)  # JS line comment, line-initial only
    return src


def status_keys(src: str) -> set[str]:
    """Every key published through `_set(name, key=…)`, taken from the AST.

    Only the `_set` call's OWN keywords — a regex over source text also collects the kwargs of nested
    calls, which is how `timespec` (an argument to `isoformat`) was once reported as a status key."""
    keys: set[str] = set()
    tree = ast.parse(src)
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        fn = node.func
        if not (isinstance(fn, ast.Name) and fn.id == "_set"):
            continue
        for kw in node.keywords:
            if kw.arg:  # `**{...}` has arg=None; those are handled below
                keys.add(kw.arg)
        # `_set(name, **{f"rows_{meas}": …, "last_sample": …})` — literal keys inside a splat still count
        for kw in node.keywords:
            if kw.arg is None and isinstance(kw.value, ast.Dict):
                for k in kw.value.keys:
                    if isinstance(k, ast.Constant) and isinstance(k.value, str):
                        keys.add(k.value)
    return keys


def top_status_keys(src: str) -> set[str]:
    """Every key published TOP-LEVEL — `STATUS["k"] = …` and `STATUS.setdefault("k", …)` — from the AST.

    THE BLIND SPOT THIS CLOSES (2026-09-01): `status_keys` covers `_set(name, key=…)`, the per-DEVICE
    shape, and NOTHING covered the top-level shape — so `STATUS["radio_distress"]` was computed
    nightly and read by nobody while the gate reported 0 unexplained, and `STATUS["radio_switches"]`
    repeated the pattern the same week. A count is only evidence over the population it enumerated;
    the report now names both shapes WITH their counts so "0 unexplained" carries its filter.

    Two shapes, deliberately narrow: a Subscript ASSIGN with a constant key, and a `setdefault` call's
    first constant argument (which creates the key whether or not the value is later mutated in
    place). Reads (`STATUS.get`, `STATUS["k"]` on the right-hand side) are not publications and are
    not collected."""
    keys: set[str] = set()
    tree = ast.parse(src)
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign):
            for t in node.targets:
                if (
                    isinstance(t, ast.Subscript)
                    and isinstance(t.value, ast.Name)
                    and t.value.id == "STATUS"
                    and isinstance(t.slice, ast.Constant)
                    and isinstance(t.slice.value, str)
                ):
                    keys.add(t.slice.value)
        if (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Attribute)
            and node.func.attr == "setdefault"
            and isinstance(node.func.value, ast.Name)
            and node.func.value.id == "STATUS"
            and node.args
            and isinstance(node.args[0], ast.Constant)
            and isinstance(node.args[0].value, str)
        ):
            keys.add(node.args[0].value)
    return keys


def projected_keys(src: str) -> set[str]:
    """Every key `webmon` publishes to `/api/state` — BOTH projections, from the AST.

    Anchored on dict literals by their contents (`connected`+`battery` for the per-device projection,
    `storage`+`qc` for the top-level one) rather than on line numbers or function names, so this
    survives the file moving around it.

    🔴 IT USED TO READ THE DEVICE PROJECTION ONLY, and that is how a forwarded field reached nobody.
    Every top-level block — `storage`, `qc`, `cpap`, `radio_distress`, `autopull` — sat outside the
    scan entirely, so "fields webmon forwards that monitor.html never draws" was a statement about
    one of the two projections while reading as a statement about the API. Measured when the second
    anchor was added: exactly ONE undrawn key fell out, which was the one being added at the time —
    no pre-existing debt, so the narrower scan had been lucky rather than right."""
    out: set[str] = set()
    for node in ast.walk(ast.parse(src)):
        if not isinstance(node, ast.Dict):
            continue
        ks = {k.value for k in node.keys if isinstance(k, ast.Constant) and isinstance(k.value, str)}
        if {"connected", "battery"} <= ks or {"storage", "qc"} <= ks:
            out |= ks
    return out


def public_functions(src: str) -> set[str]:
    """Module-level `def`s that are part of the module's surface (not `_private`)."""
    out: set[str] = set()
    for node in ast.parse(src).body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and not node.name.startswith("_"):
            out.add(node.name)
    return out


# ── SCAN 6's population helper ────────────────────────────────────────────────────────────────────
def importers(root: str, module: str) -> set:
    """Files under `root` that IMPORT `module`, excluding tests and the module itself. PURE-ish.

    Matches `import m`, `import m as x`, `from m import ...` — anchored so `import status_union_x`
    cannot satisfy `status_union`, and so the word appearing in prose or a call cannot either. Only
    an IMPORT counts, because that is the only thing that makes a module reachable."""
    # ⚠️ A STATIC `import` IS NOT THE ONLY WAY IN, and assuming it was produced a FALSE POSITIVE on
    # the first run: `tools/mutate_diff.py` loads `mmeta` with
    # `importlib.util.spec_from_file_location("mmeta", HERE / "mmeta.py")` + `exec_module`, which no
    # import-line regex can see. A reachability gate that cries wolf gets switched off, so the
    # dynamic form counts too — matched ONLY on the module name as the first argument of
    # `spec_from_file_location`, which is how a file-location load necessarily spells it.
    #
    # ⚠️ AND NOT ON A BARE "<module>.py" LITERAL, which was my first attempt and was WORSE than the
    # bug it fixed. `tools/mutate.py:121` holds `SKIP = {..., "adapter_ab.py"}` — a SKIP LIST, the
    # exact opposite of reachability — and matching the literal counted it as an import, silencing a
    # genuine orphan. A pattern loose enough to be satisfied by a file being EXCLUDED is not evidence
    # of anything.
    esc = re.escape(module)
    pat = re.compile(
        r"^\s*(?:import\s+%s(?:\s+as\s+\w+)?\s*$|from\s+%s\s+import\b)" % (esc, esc)
        + r"|spec_from_file_location\(\s*[\'\"]%s[\'\"]" % esc,
        re.M,
    )
    found = set()
    for dirpath, _dirs, names in os.walk(root):
        if os.sep + "tests" in dirpath or "node_modules" in dirpath or os.sep + ".venv" in dirpath:
            continue
        for n in names:
            if not n.endswith(".py") or n == module + ".py":
                continue
            try:
                # COMMENTS STRIPPED: `timeline.py` names `adapter_ab.night_profile` in a comment, and
                # counting prose as reachability is the masking this whole tool exists to refuse —
                # the same lesson `_code_only` records for the function scan.
                raw = open(os.path.join(dirpath, n), encoding="utf-8").read()
                decommented = re.sub(r"(?m)#.*$", "", raw)
                if pat.search(decommented):
                    found.add(os.path.relpath(os.path.join(dirpath, n), root))
            except OSError:
                continue  # a file we cannot read cannot be shown to import anything, so this scan
                # FAILS TOWARD "unwired" — toward reporting, never toward hiding
    return found


def is_entry_point(text: str) -> bool:
    """True when a module is runnable on its own — `if __name__ == "__main__"`.

    An entry point is reachable BY BEING RUN, so nothing needs to import it and its absence from
    every import line says nothing. Omitting this test would flag every script in the tree."""
    return bool(re.search(r'if\s+__name__\s*==\s*[\'"]__main__[\'"]', text))


def _all_functions(src: str) -> "tuple[set[str], set[str]]":
    """`(functions, methods)` defined in one module — EVERY def, private and nested included.

    Split ON PURPOSE. A bare-Name call `open(f)` can only reach a FUNCTION; `self.open(...)` can only
    reach a METHOD. Three writers define `def open(self, …)` and one name-only set then claimed every
    builtin `open(path)` in the tree as a call to them — 11 provenances on one slot, all builtin."""
    tree = ast.parse(src)
    methods: set[str] = set()
    for cls in (n for n in ast.walk(tree) if isinstance(n, ast.ClassDef)):
        for n in cls.body:
            if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)):
                methods.add(n.name)
    funcs = {n.name for n in ast.walk(tree) if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))} - methods
    return funcs, methods


def provenance(node: ast.AST, defined: set, scope: dict, depth: int = 0) -> str:
    """How an argument VALUE arrived at a call site — the classifier scan 7 compares across callers.

    `CALL:<name>`  the value was DERIVED by calling <name>, a function DEFINED in the tree
    `CONFIG`       the value was READ from a mapping        (`wcfg.get("usb_path")`, `cfg["usb_path"]`)
                   ⚠️ syntactically "a mapping read", which is why `channels.get(name, [])` — a DATA
                   dict — is CONFIG too. That is the classifier's known false-positive mechanism (1 of
                   692 slots on 2026-09-20, allowlisted); it is not tuned away by receiver NAME because
                   `cfg`/`wcfg`/`t`/`target` all carry configuration here and a name rule would guess.
    `NAME` · `ATTR` · `CONST` · `UNKNOWN`   — recorded, but never by themselves a divergence.

    THREE UNWRAPPINGS, each bought by a plant that failed:

    · `IfExp` (PARTIAL-ADOPTION §4.2). The real defect was `adapter_usb_id(_cp_hci) if _cp_hci else
      None`; a classifier that knew only a bare `Call` returned UNKNOWN, the pair never formed, and the
      probe reported two BUILTINS instead of the one thing it was written to find. First informative
      branch wins; a `None` fallback is not a provenance.
    · BUILTIN WRAPPERS. The actual call sites are `_usb_rebind(str(_cp_usb))` — `str` is not a
      mechanism anyone could have failed to adopt, so a call to a name NOT defined in the tree is
      unwrapped to its first argument. Only a DEFINED callee is a `CALL:` provenance; `len(xs)` against
      `cfg["n"]` was the first false flag on real source.
    · ONE ASSIGNMENT UPSTREAM. Both real sites pass a NAME whose derivation and config read are the
      assignments a line above. A call-site-only classifier is blind to the instance it was tuned
      against — the first four plants put the derivation inline and could not see this. `scope` maps
      each name assigned in the enclosing function to its value; one hop, never a chain, so the
      classifier stays bounded and the result stays explainable.

    ⚠️ CONFIG requires a STRING key. `xs[0]` is list indexing, not a configuration read."""
    if depth > 3:
        return "UNKNOWN"
    if isinstance(node, ast.IfExp):
        for branch in (node.body, node.orelse):
            k = provenance(branch, defined, scope, depth + 1)
            if k not in ("UNKNOWN", "CONST"):
                return k
        return provenance(node.body, defined, scope, depth + 1)
    if isinstance(node, ast.Call):
        fn = node.func
        if isinstance(fn, ast.Attribute) and fn.attr == "get":
            return "CONFIG"
        name = _consumer_name(node)
        if name in defined:
            return "CALL:%s" % name
        # a builtin / foreign wrapper is transparent: classify what it wraps
        if node.args:
            return provenance(node.args[0], defined, scope, depth + 1)
        return "UNKNOWN"
    if isinstance(node, ast.Subscript):
        key = _assign_key(node)
        if key and key in scope:
            # a tracked slot IS its binding — `out["k"] = h` with `h` a parameter is NAME, not a config read
            return provenance(scope[key], defined, scope, depth + 1)
        sl = node.slice
        return "CONFIG" if isinstance(sl, ast.Constant) and isinstance(sl.value, str) else "UNKNOWN"
    if isinstance(node, ast.Constant):
        return "CONST"
    if isinstance(node, ast.Name):
        if node.id in scope:
            k = provenance(scope[node.id], defined, scope, depth + 1)
            if k != "NAME":
                return k
        return "NAME"
    if isinstance(node, ast.Attribute):
        return "ATTR"
    return "UNKNOWN"


def _assign_key(target: ast.AST) -> "str | None":
    """The scope key an assignment target binds: `x` for a Name, `out["k"]` for a string-keyed
    subscript on a Name (storage_targets normalises INTO a dict slot and reads it back one line
    later — untracked, the read-back is a CONFIG and the sibling caller's `mp = _abs_path(...)` is a
    CALL, a false pair). Anything else binds nothing this classifier follows."""
    if isinstance(target, ast.Name):
        return target.id
    if (
        isinstance(target, ast.Subscript)
        and isinstance(target.value, ast.Name)
        and isinstance(target.slice, ast.Constant)
        and isinstance(target.slice.value, str)
    ):
        return "%s[%r]" % (target.value.id, target.slice.value)
    return None


def _assignments(body: list) -> list:
    """`[(lineno, key, value)]` for every single-target assignment in ONE statement list, in source
    order, WITHOUT descending into nested `def`/`class` (their names are theirs). The caller filters
    by line, because `share = _abs_path(share, …)` binds `share` AT the call that consumes it and
    last-assignment-wins then read the config value as derived by its own consumer."""
    out: list = []
    stack = list(body)
    while stack:
        node = stack.pop(0)
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            continue
        if isinstance(node, ast.Assign) and len(node.targets) == 1:
            key = _assign_key(node.targets[0])
            if key:
                out.append((node.lineno, key, node.value))
        elif isinstance(node, ast.AnnAssign) and node.value is not None:
            key = _assign_key(node.target)
            if key:
                out.append((node.lineno, key, node.value))
        for field in ("body", "orelse", "finalbody", "handlers"):
            stack.extend(getattr(node, field, []) or [])
    return out


def _scope_at(assigns: list, lineno: int) -> dict:
    """`{key: value}` — for each key, the LAST assignment strictly before `lineno`."""
    scope: dict = {}
    for ln, key, value in assigns:
        if ln < lineno:
            scope[key] = value
    return scope


def _module_of(path: str) -> str:
    """`radioclock` for `…/radioclock.py` — the import name a bare call resolves against."""
    return os.path.splitext(os.path.basename(path))[0]


def _consumer_name(call: ast.Call) -> "str | None":
    """The consumer a call site belongs to, or None when the callee is a FOREIGN method.

    `get`, `join`, `write` all flagged on the first real-source run: some class in the tree defines a
    method by that name, and a name-only match then claims every `wcfg.get(...)` and `"".join(...)`
    as a call to it — same name, two populations. A bare Name is ours; a `self.` method is ours; a
    call on any other receiver is that receiver's method and not a population this scan owns."""
    fn = call.func
    if isinstance(fn, ast.Name):
        return fn.id
    if isinstance(fn, ast.Attribute) and isinstance(fn.value, ast.Name) and fn.value.id == "self":
        return "self." + fn.attr
    return None


def divergent_provenance(files: list[str], src: dict) -> tuple[list[dict], dict]:
    """Scan 7 — ONE consumer, TWO callers, the same parameter arriving DERIVED at one and READ FROM
    CONFIG at the other. `[rows], {population}`.

    THE THIRD SIBLING in this tool's taxonomy. Scan 1 finds a check that reports to nobody (n == 0).
    This finds a check that reports to only SOME of the places that need it (0 < n < should_be) — and
    it is the one that survives review, because a zero-consumer mechanism looks BROKEN while a
    one-of-two mechanism looks FINISHED. Six instances in one day (PARTIAL-ADOPTION-DETECTION §1), every
    one with passing tests and at least one real caller.

    THE DENOMINATOR IS THE CONSUMER, NOT THE MECHANISM (Heron's reframe, §3). "Who should have adopted
    `adapter_usb_id`?" is not derivable from syntax. "Who calls `_usb_rebind`?" is 2, and is. So the rule
    is narrow ON PURPOSE: flag only when one slot of one defined consumer sees BOTH a `CALL:<defined>`
    provenance and a `CONFIG` provenance across its callers. A config read is often CORRECT (the CPAP's
    `ble_stream.adapter` is configured, §4.1); "config reads are suspect" would convict working code,
    and two callers that both read config are exactly the case that must NOT flag."""
    defined: set[str] = set()
    trees: dict = {}
    home: dict[str, dict[str, str]] = {}  # file → {bare name → owning module}
    for f in files:
        trees[f] = ast.parse(src[f])
        funcs, methods = _all_functions(src[f])
        defined |= funcs | {"self." + m for m in methods}
        home[f] = {n: _module_of(f) for n in funcs}
    stems = {_module_of(f) for f in files}
    for f, tree in trees.items():
        # `from radioclock import probe` — b.py's `probe(...)` IS radioclock's; a bare name a module
        # neither defines nor imports from THIS tree reaches nothing this scan owns
        for node in ast.walk(tree):
            if isinstance(node, ast.ImportFrom) and node.module and node.module.split(".")[-1] in stems:
                for alias in node.names:
                    home[f].setdefault(alias.asname or alias.name, node.module.split(".")[-1])
    sites: dict[str, list[dict]] = {}
    for f, tree in trees.items():
        fn_nodes = [n for n in ast.walk(tree) if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))]
        fn_assigns = [(fn, _assignments(fn.body)) for fn in fn_nodes]
        module_assigns = _assignments(tree.body)
        for call in (n for n in ast.walk(tree) if isinstance(n, ast.Call)):
            name = _consumer_name(call)
            if name not in defined:
                continue
            if name.startswith("self."):
                consumer = "%s:%s" % (_module_of(f), name)
            elif name in home[f]:
                consumer = "%s:%s" % (home[f][name], name)
            else:
                continue
            # innermost enclosing function wins; the module's TOP-LEVEL bindings sit beneath it —
            # never another function's (a parameter `root` once inherited main()'s `root = cfg["root"]`)
            scope = _scope_at(module_assigns, call.lineno)
            for fn, assigns in fn_assigns:
                if fn.lineno <= call.lineno <= (fn.end_lineno or fn.lineno):
                    scope.update(_scope_at(assigns, call.lineno))
            for i, a in enumerate(call.args):
                sites.setdefault(consumer, []).append(
                    {"slot": i, "kind": provenance(a, defined, scope), "file": f, "line": call.lineno}
                )
            for kw in call.keywords:
                if kw.arg:
                    sites.setdefault(consumer, []).append(
                        {"slot": kw.arg, "kind": provenance(kw.value, defined, scope), "file": f, "line": call.lineno}
                    )
    rows: list[dict] = []
    consumers_2plus = 0
    slots = 0
    for consumer in sorted(sites):
        entries = sites[consumer]
        if len({(e["file"], e["line"]) for e in entries}) < 2:
            continue
        consumers_2plus += 1
        by_slot: dict = {}
        for e in entries:
            by_slot.setdefault(e["slot"], []).append(e)
        for slot in sorted(by_slot, key=str):
            slots += 1
            provs = by_slot[slot]
            kinds = {e["kind"] for e in provs}
            if any(k.startswith("CALL:") for k in kinds) and "CONFIG" in kinds:
                rows.append(
                    {
                        "consumer": consumer.split(":", 1)[1],
                        "module": consumer.split(":", 1)[0],
                        "slot": slot,
                        "provenances": [{"kind": e["kind"], "file": e["file"], "line": e["line"]} for e in provs],
                        "allowed": ALLOW_PROVENANCE.get(consumer.split(":", 1)[1]),
                    }
                )
    return rows, {"files": len(files), "consumers_with_2plus_callers": consumers_2plus, "slots": slots}


# ── ONE PASS PER TEXT, NOT ONE REGEX PER NAME ───────────────────────────────────────────────────────
# Scans 2 and 4 counted every name with its own `re.findall(r"\b<name>\b", text)` over the whole corpus:
# 2,269 full-text searches, 15 of the scan's ~21 s (cProfile, 2026-10-05), and the scan runs in eight
# tests and in CI's structural gate. These count every word once and answer by lookup — EXACTLY the
# old numbers, not an approximation:
#   · uses `\b<name>\b` for a name made only of word characters is the number of maximal `\w+` runs
#     equal to it — a boundary on both sides is precisely "the run is the name".
#   · defs `<kw>\s+<name>\b` is counted with a ZERO-WIDTH lookahead at every position, so a definition
#     that starts inside a previous match is still seen, as the per-name search saw it.
# A name with a non-word character (JS allows `$`) is not a `\w+` run and keeps the per-name regex.
# So does a name that ENDS WITH the keyword (`undef`): only then can two `<kw>\s+<name>` matches overlap
# (the second's keyword must end where the first's name ends, since a name holds no whitespace), and the
# per-name `findall`, being non-overlapping, counts one where the lookahead counts two. Found by the
# random identity test, not by reading.
# `tests/test_find_unwired.py` asserts both identities on random text and the real tree's equality.
_WORD = re.compile(r"\w+")


def word_counts(text: str) -> Counter:
    return Counter(_WORD.findall(text))


def def_counts(text: str, kw: str) -> Counter:
    return Counter(m.group(1) for m in re.finditer(r"(?=%s\s+(\w+))" % re.escape(kw), text))


def _uses_defs(name: str, text: str, kw: str, words: Counter, defs: Counter) -> tuple[int, int]:
    if _WORD.fullmatch(name) and not name.endswith(kw):
        return words[name], defs[name]
    return (
        len(re.findall(r"\b%s\b" % re.escape(name), text)),
        len(re.findall(r"%s\s+%s\b" % (re.escape(kw), re.escape(name)), text)),
    )


def scan(root: "str | None" = None) -> dict:
    # `root=None` then `root or HERE`, NOT `root=HERE` as a default. A default argument binds at DEF
    # time, so `HERE` was frozen at import and `main()` could not be redirected at all — patching the
    # module constant changed nothing. Same shape as the decorative parameter above: the caller believes
    # it took effect. Reading it at CALL time is what makes both the tests and the tool honest.
    root = root or HERE
    files = _pyfiles(root)
    src = {f: open(os.path.join(root, f), encoding="utf-8").read() for f in files}
    consumers = ""
    for name in CONSUMERS:
        p = os.path.join(root, name)
        if os.path.exists(p):
            # COMMENTS OUT, STRINGS IN — see `_comments_only`. Raw text here meant a key named in prose
            # counted as a key that reached a consumer, and the prose that did it was a comment saying
            # the field reached nobody.
            consumers += _comments_only(p)

    pop_keys = set()
    pop_top_keys = set()
    pop_rendered = set()
    pop_js = set()
    orphan_keys = []
    if "capture.py" in src:
        pop_keys = status_keys(src["capture.py"])
        pop_top_keys = top_status_keys(src["capture.py"])
        # BOTH publication shapes, each row saying WHICH it came through. One rule (a key named in no
        # consumer reaches nobody), two populations — and the report prints both counts, because a
        # "0 unexplained" that does not name what it enumerated is the examined-nothing shape one
        # level up (the top-level shape was invisible here while STATUS["radio_distress"] and then
        # STATUS["radio_switches"] sat unread).
        for shape, population in (
            ("_set(name, key=…)", pop_keys),
            ("STATUS[key]= / STATUS.setdefault(key,…)", pop_top_keys - pop_keys),
        ):
            for key in sorted(population):
                if re.search(r"\b%s\b" % re.escape(key), consumers):
                    continue
                orphan_keys.append({"key": key, "shape": shape, "allowed": ALLOW_KEYS.get(key)})

    # every .py including probes, plus the shell helpers and tools — a function called only by a probe
    # or a helper script is wired, just not from the daemon.
    # PER FILE, not one string — so a spent allowlist entry can NAME the file whose bare-name match
    # un-orphaned its subject (residue 2026-09-06-find-unwired-prose-unorphans: an English word in a
    # new shell log line un-orphaned an unrelated Python function and the report named nothing the
    # author had touched). The decision below still reads the concatenation; only the diagnostic
    # reads the parts.
    corpus: dict[str, str] = {}
    for dirpath, _dirs, names in os.walk(root):
        if os.sep + "tests" in dirpath or "node_modules" in dirpath or os.sep + ".venv" in dirpath:
            continue
        for n in names:
            # ⚠️ SKIP THIS FILE. The allowlist NAMES the functions it excuses, so scanning our own source
            # counts each entry as a usage — and the entry then vanishes from the report entirely rather
            # than printing as "(allowed)", which is the exact opposite of the stated design ("a
            # suppression you cannot see is how the next real finding hides behind a stale entry").
            # Measured 2026-08-14: adding three allowlist entries silently removed all three rows.
            # A scanner must not count its own suppression file as evidence the code is wired.
            if os.path.abspath(os.path.join(dirpath, n)) == os.path.abspath(__file__):
                continue
            if n.endswith((".py", ".sh")):
                p = os.path.join(dirpath, n)
                corpus[os.path.relpath(p, root)] = _code_only(p)
    everything = "".join(corpus.values())

    # ── SCAN 3 · FORWARDED BUT NEVER DRAWN ──────────────────────────────────────────────────────────
    # The next link in the same chain. Scan 1 asks whether a published key reaches a consumer, and
    # `webmon.py` counts as one — so forwarding a field satisfies it while the field still reaches
    # nobody's eyes. `worn_why`'s own comment in that projection makes the argument for this scan: *"The
    # daemon logs the conflict; a log line does not reach the person looking at the monitor."* Correct,
    # and it applies one layer further on: a field published to a JSON endpoint nobody reads is not
    # published to an operator either.
    orphan_rendered = []
    wm = os.path.join(root, "webmon.py")
    mon = os.path.join(root, "monitor.html")
    if os.path.exists(wm) and os.path.exists(mon):
        html = open(mon, encoding="utf-8", errors="replace").read()
        keys = projected_keys(open(wm, encoding="utf-8").read())
        pop_rendered = set(keys)
        if not keys:
            # FAIL LOUD, NOT OPEN. An anchor that stops matching returns an empty set, and an empty set
            # reports "0 unexplained" forever — a scan that examines nothing and calls it clean, which is
            # the failure this whole tool exists to name. Losing the anchor must red, not go quiet.
            orphan_rendered.append(
                {
                    "key": "<projection not found — the AST anchor in projected_keys() no longer matches webmon.py>",
                    "allowed": None,
                }
            )
        # 🔴 STRIP COMMENTS FIRST. A word-boundary match over the raw file counts a MENTION as a
        # rendering — and `autopull` was mentioned in monitor.html only inside a comment describing
        # this exact defect class, so the scan reported it drawn while nothing drew it. A gate fooled
        # by prose about the bug it exists to catch. `importers()` already decomments for the same
        # reason on the Python side; this is that rule applied to the surface it was missing from.
        drawn = re.sub(r"<!--.*?-->|/\*.*?\*/", "", html, flags=re.S)
        drawn = re.sub(r"(?m)^\s*//.*$", "", drawn)
        drawn_words = word_counts(drawn)
        for key in sorted(keys):
            # Same identity as `_uses_defs`: a word-only key occurs as `\bkey\b` iff it is one of the
            # text's maximal `\w+` runs. Anything else keeps the per-key search.
            if (drawn_words[key] > 0) if _WORD.fullmatch(key) else re.search(r"\b%s\b" % re.escape(key), drawn):
                continue
            orphan_rendered.append({"key": key, "allowed": ALLOW_RENDERED.get(key)})

    # ── SCAN 4 · A HANDLER WITH NO CONTROL ──────────────────────────────────────────────────────────
    # Scan 3 asks whether a published field is REFERENCED in monitor.html — and a reference inside a
    # function nothing calls is not a rendering. Removing `${lastSampleText(d)}` from the device row left
    # scan 3 perfectly green, because the key still appeared inside the helper's own body. Same shape as
    # scan 2's `uses - defs`: the definition is not a use. It found `syncAllTime` on its first run — a
    # complete host+all-devices clock sync, POSTing a registered endpoint, with no button in the page.
    orphan_js = []
    if os.path.exists(mon):
        html_js = open(mon, encoding="utf-8", errors="replace").read()
        pop_js = set(re.findall(r"function\s+([A-Za-z_$][\w$]*)\s*\(", html_js))
        js_words, js_defs = word_counts(html_js), def_counts(html_js, "function")
        for fn in sorted(pop_js):
            uses, defs = _uses_defs(fn, html_js, "function", js_words, js_defs)
            if uses - defs <= 0:
                orphan_js.append({"func": fn, "allowed": ALLOW_JS.get(fn)})

    orphan_funcs = []
    py_words, py_defs = word_counts(everything), def_counts(everything, "def")
    for f in files:
        for fn in sorted(public_functions(src[f])):
            # BARE NAME, not `fn(` — a callback reference like `to_thread(prune_old_nights, …)` has no
            # parenthesis, and matching one made retention and archiving read as dead.
            uses, defs = _uses_defs(fn, everything, "def", py_words, py_defs)
            if uses - defs <= 0:
                orphan_funcs.append({"module": f, "func": fn, "allowed": ALLOW_FUNCS.get(fn)})
    # ── SCAN 6 · A MODULE NOTHING IMPORTS ───────────────────────────────────────────────────────────
    # 🔴 THE DIRECTION THIS TOOL COULD NOT LOOK, found 2026-08-31 while triaging the adapter-pinning
    # brief. Every scan above asks "is this FUNCTION wired". None asks "is this MODULE reachable at
    # all" — and a whole module built, tested, and imported by nothing slips through, green.
    #
    # `status_union.py` was the proof: the entire §3.6 merge layer, complete with tests, imported by
    # nothing but its own test file, and it appeared NOWHERE in this report. TWO masks operated at
    # once, which is why neither the function scan nor a reader caught it:
    #
    #   1. INTERNAL CALLS COVER THE LEAVES. `merge()` calls expected_instances / read_instance /
    #      instance_health, so each has uses=2, defs=1 and passes `uses - defs > 0`. A module's own
    #      cohesion made it look wired.
    #   2. A GENERIC NAME COVERS THE ROOT. `merge` also occurs in nightqc.py, cpap_inventory.py and
    #      capture.py, all unrelated. The word-boundary scan cannot tell those from a call.
    #
    # `adapter_pool` has the same shape: its three leaf entry points were flagged and allowlisted,
    # while `usable_pool` and `assign` were masked by internal calls the entire time — so the report
    # showed three explained orphans in a module that is wholly unreachable.
    #
    # ⚠️ IMPORT IS THE ONLY EVIDENCE ACCEPTED, and an ENTRY POINT is exempt. A module with
    # `if __name__ == "__main__"` is reachable by being RUN, so its absence from every import line
    # says nothing about it. Without that exemption every script in the tree would flag.
    orphan_modules = []
    for f in files:
        mod = f[:-3]
        text = src[f]
        if is_entry_point(text) or not public_functions(text):
            continue
        if importers(root, mod):
            continue
        orphan_modules.append(
            {"module": mod, "funcs": sorted(public_functions(text)), "allowed": ALLOW_MODULES.get(mod)}
        )

    # ── SCAN 5 · A SUPPRESSION THAT EXCUSES NOTHING ─────────────────────────────────────────────────
    # THE BLIND SPOT IN THIS TOOL'S OWN DESIGN, found 2026-08-26 while wiring `cpap_spool.sync_spool`.
    # Every scan above answers "is this wired?"; none answers "is this EXCUSE still needed?" When a
    # function finally gets wired it simply DROPS OFF the report — and its allowlist entry, with its
    # carefully-argued reason, sits here inert and invisible. That is the exact failure this file's
    # header names ("a suppression you cannot see is how the next real finding gets hidden behind a
    # stale entry"), reached from the one direction the header did not look: not a suppression that is
    # too broad, but one whose subject no longer exists.
    #
    # It is not hypothetical bookkeeping. `sync_spool`'s entry had to be deleted BY HAND at wiring
    # time, and nothing anywhere would have said so — the report was green with the dead entry in it.
    # Worse, the entry NAMES a function, so if a future refactor reintroduces that name in a genuinely
    # unwired state, the stale excuse silences the finding on sight.
    #
    # An entry is stale when it matched nothing THIS RUN. That is the whole test, and it cannot false-
    # positive: the scans above report every unwired name, so a name absent from them is wired,
    # deleted, or renamed — and all three mean the excuse is spent.
    # Every public function DEFINED in the scanned tree, so an allowlist entry can be judged only
    # against a population that actually contains its subject.
    divergent, examined_prov = divergent_provenance(files, src)
    defined = set()
    for f in files:
        defined |= public_functions(src[f])
    # Every module in the scanned tree — scan 6's population, and the module-level twin of `defined`.
    pop_modules = {f[:-3] for f in files}
    stale = []
    for label, allow, reported in (
        ("ALLOW_KEYS", ALLOW_KEYS, {r["key"] for r in orphan_keys}),
        ("ALLOW_FUNCS", ALLOW_FUNCS, {r["func"] for r in orphan_funcs}),
        ("ALLOW_RENDERED", ALLOW_RENDERED, {r["key"] for r in orphan_rendered}),
        ("ALLOW_JS", ALLOW_JS, {r["func"] for r in orphan_js}),
        ("ALLOW_PROVENANCE", ALLOW_PROVENANCE, {r["consumer"] for r in divergent}),
        ("ALLOW_MODULES", ALLOW_MODULES, {r["module"] for r in orphan_modules}),
    ):
        # ⚠️ AN ENTRY IS STALE ONLY IF ITS SUBJECT WAS IN THE POPULATION THIS SCAN ENUMERATED and is
        # no longer reported. If the
        # named function is not defined in the scanned tree at all, this scan cannot say anything
        # about it — the allowlist is a constant describing the WHOLE repo, so pointing `scan()` at a
        # subtree (or a test fixture) would otherwise mark every entry spent and make the count a
        # property of the ROOT rather than of the allowlist. `applies` is what keeps the verdict about
        # the entry. (A first attempt gated on "is this the full tree", which was the wrong axis: a
        # fixture that sets HERE to itself IS the full tree by that test, and still knows nothing
        # about `close_harvest_decision`.)
        applies = {
            "ALLOW_FUNCS": defined,
            "ALLOW_KEYS": pop_keys | pop_top_keys,
            "ALLOW_RENDERED": pop_rendered,
            "ALLOW_JS": pop_js,
            # a provenance entry applies only to a consumer scan 7 actually saw with 2+ callers
            "ALLOW_PROVENANCE": {r["consumer"] for r in divergent} | set(ALLOW_PROVENANCE) & defined,
            # 🔴 THE POPULATION IS THE TREE, NOT THE CANDIDATES SCAN 6 KEPT, and that distinction is
            # the whole finding of residue 2026-11-04-the-unwired-allowlist-waits-on-a-writer-that-
            # already-ships. An ENTRY POINT is exempt from scan 6, so the day a module grows
            # `if __name__ == "__main__"` its entry stops being able to match — it excuses nothing
            # from then on, and scoping this to the candidate set would hide exactly that case.
            # Measured 2026-11-04: `unseal` and `ble_visibility` had both grown one, and both entries
            # sat spent and green because ALLOW_MODULES was in NO staleness table at all.
            "ALLOW_MODULES": pop_modules,
        }[label]
        for name in sorted((set(allow) & applies) - reported):
            # WHERE the un-orphaning match lives, for ALLOW_FUNCS: every corpus file whose code carries
            # the bare name without defining it. A stale entry then costs one look instead of a bisect,
            # and a match in a .sh string or an unrelated module reads as what it is.
            where = (
                sorted(
                    f
                    for f, t in corpus.items()
                    if re.search(r"\b%s\b" % re.escape(name), t) and not re.search(r"def\s+%s\b" % re.escape(name), t)
                )
                if label == "ALLOW_FUNCS"
                else []
            )
            stale.append({"list": label, "name": name, "allowed": None, "where": where, "reason": allow[name]})

    return {
        "orphan_status_keys": orphan_keys,
        "orphan_functions": orphan_funcs,
        # The FILTER, beside the count it qualifies: which publication shapes scan 1 enumerated,
        # and how many keys each contributed. "0 unexplained" without this is a claim about an
        # unnamed population — the exact hole the top-level shape hid in.
        "examined_status_shapes": {
            "_set(name, key=…)": len(pop_keys),
            "STATUS[key]= / STATUS.setdefault(key,…)": len(pop_top_keys - pop_keys),
        },
        "orphan_modules": orphan_modules,
        "orphan_rendered": orphan_rendered,
        "orphan_js": orphan_js,
        # scan 7, with its population beside it: files scanned, consumers that had 2+ call sites,
        # and argument slots compared. A "0 flagged" without these is the examined-nothing shape.
        "divergent_provenance": divergent,
        "examined_provenance": examined_prov,
        "stale_allowlist": stale,
        # ⚠️ STALENESS IS ONLY MEANINGFUL AGAINST THE TREE THE ALLOWLIST DESCRIBES. `ALLOW_FUNCS`
        # is a module constant about THIS repo; point `scan()` at a fixture tree or a subtree and
        # every entry matches nothing and reads as spent. The count would be a property of the
        # ROOT, not of the allowlist. So the scan reports staleness always (visibility costs
        # nothing) and `--check` only ENFORCES it on a full-repo scan.
        "full_tree": os.path.abspath(root) == os.path.abspath(HERE),
    }


# ── THE OBJECT (VERDICT-CONTRACT §3b/§3d — residue 2026-10-12-find-unwired-has-not-adopted-the-verdict-
# schema-so-check-sh-can-never-read-pass) ────────────────────────────────────────────────────────────
# `check.sh` aggregates its blocking children into ONE object, and reads a tool of OURS by provenance:
# a child that publishes no `tepna.verdict/1` counts UNKNOWN whatever its exit code. This was the last
# such child, so the box gate's machine-readable status could never be PASS on a fully green run. The
# tool now states its own verdict, over its own population: THE FINDINGS IT EXAMINED — every row of the
# five gated scans (allowed or not) plus every allowlist entry it checked for being spent. The criterion
# is pre-stated and does not move with the data: unexplained findings + spent suppressions == 0, exactly
# the sum `--check` already exits 1 on. Scan 7 (divergent provenance) is ADVISORY and stays outside it,
# carried in `result` for a reader and nowhere in the status.
#
# ⚠️ AN EMPTY POPULATION IS NOT_RUN, NEVER PASS. A scan that examined no finding (an empty tree, a
# broken enumeration) has said nothing, and the contract forbids a PASS over `checked: 0` for exactly
# that reason. The real tree always carries allowlisted rows, so this arm fires only for a blind scan.
GATE = "find-unwired"
TOOL = "capture-host/tools/find_unwired.py"
CRITERION = {
    "name": "unexplained_findings_plus_spent_suppressions",
    "threshold": 0,
    "unit": "findings",
    "direction": "eq",
}
_GATED_SCANS = ("orphan_status_keys", "orphan_functions", "orphan_rendered", "orphan_js", "orphan_modules")


def _examined(res: dict) -> int:
    """The verdict's population: every row of the gated scans, allowed or not, plus every spent entry."""
    return sum(len(res[scan_name]) for scan_name in _GATED_SCANS) + len(res["stale_allowlist"])


def verdict_object(res: dict) -> dict:
    """ONE `tepna.verdict/1` over a `scan()` result. PURE."""
    rows = [r for scan_name in _GATED_SCANS for r in res[scan_name]]
    live = [r for r in rows if not r["allowed"]]
    stale = res["stale_allowlist"]
    examined = _examined(res)
    pop = {"checked": examined, "eligible": examined, "excluded": 0}
    result = {
        "unexplained": len(live),
        "allowed": len(rows) - len(live),
        "spentSuppressions": len(stale),
        "byScan": {scan_name: len(res[scan_name]) for scan_name in _GATED_SCANS},
        "advisoryDivergentProvenance": sum(1 for r in res["divergent_provenance"] if not r["allowed"]),
        "examinedStatusShapes": dict(res["examined_status_shapes"]),
    }
    evidence = [TOOL]
    if examined == 0:
        return VD.make(
            gate=GATE,
            status="NOT_RUN",
            population=pop,
            criterion=CRITERION,
            result=None,
            evidence=evidence,
            tool=TOOL,
            reason="the scan examined no finding and no allowlist entry — nothing was judged",
        )
    n = len(live) + len(stale)
    if n:
        return VD.make(
            gate=GATE,
            status="FAIL",
            population=pop,
            criterion=CRITERION,
            result=result,
            evidence=evidence,
            tool=TOOL,
            reason="%d unexplained finding(s) and %d spent allowlist entr%s among %d examined"
            % (len(live), len(stale), "y" if len(stale) == 1 else "ies", examined),
        )
    return VD.make(
        gate=GATE,
        status="PASS",
        population=pop,
        criterion=CRITERION,
        result=result,
        evidence=evidence,
        tool=TOOL,
        reason=None,
    )


def refusal_object(why: str) -> dict:
    """The scan could not run (the interpreter floor): examined nothing, so NOT_RUN with the reason. PURE."""
    return VD.make(
        gate=GATE,
        status="NOT_RUN",
        population={"checked": 0, "eligible": 0, "excluded": 0},
        criterion=CRITERION,
        result=None,
        evidence=[TOOL],
        tool=TOOL,
        reason="refused before scanning — " + why,
    )


def verdict_sample() -> dict:
    """The object the adoption gate reads (`--verdict-sample`): a SYNTHETIC scan result — two explained
    findings, nothing unexplained, nothing spent — so it needs no tree and no particular interpreter."""
    row = {"key": "synthetic", "allowed": "explained"}
    return verdict_object(
        {
            "orphan_status_keys": [row],
            "orphan_functions": [row],
            "orphan_rendered": [],
            "orphan_js": [],
            "orphan_modules": [],
            "stale_allowlist": [],
            "divergent_provenance": [],
            "examined_status_shapes": {"_set(name, key=…)": 1},
        }
    )


def _verdict_out(argv: list[str]) -> "str | None":
    """The PATH after `--verdict-out`, or None when the flag is absent. A flag with no path raises
    ValueError — `main` turns it into a usage error rather than guessing a location."""
    if "--verdict-out" not in argv:
        return None
    i = argv.index("--verdict-out")
    if i + 1 >= len(argv) or argv[i + 1].startswith("--"):
        raise ValueError("--verdict-out needs a path")
    return argv[i + 1]


def main(argv: list[str]) -> int:
    if argv == ["--verdict-sample"]:  # the adoption gate's cmd — no tree, no interpreter floor
        print(json.dumps(verdict_sample(), indent=1))
        return 0
    try:
        out_path = _verdict_out(argv)
    except ValueError as e:
        print("usage: find_unwired.py [--json | --check] [--verdict-out PATH] | --verdict-sample — " + str(e))
        return 2
    # REFUSE before scanning, in every mode: a `--json` dump from a blind tokenizer is as wrong as a
    # `--check` verdict from one, and a bare report read by a human is the mode most likely to be
    # believed. 2 is the code every gate in this tree uses for "could not examine", distinct from 1.
    floor_why = interpreter_floor_reason(sys.version_info)
    if floor_why:
        print("✖ REFUSING — " + floor_why)
        if out_path:
            VD.write(out_path, refusal_object(floor_why))
        return 2
    res = scan()
    if out_path:
        obj = verdict_object(res)
        VD.write(out_path, obj)
        print("  verdict: %s → %s" % (obj["status"], out_path))
    if "--json" in argv:
        print(json.dumps(res, indent=2))
        return 0
    for label, rows, fmt in (
        (
            "status keys published by capture.py and read by nothing",
            res["orphan_status_keys"],
            lambda r: "%-24s via %s" % (r["key"], r.get("shape", "?")),
        ),
        (
            "public functions referenced only by tests",
            res["orphan_functions"],
            lambda r: "%s  %s" % (r["module"], r["func"]),
        ),
        ("fields webmon forwards that monitor.html never draws", res["orphan_rendered"], lambda r: r["key"]),
        ("monitor.html handlers with no control that calls them", res["orphan_js"], lambda r: r["func"]),
        (
            "modules NOTHING imports — every public function in them is unreachable",
            res.get("orphan_modules", []),
            lambda r: "%s  (%d public fn%s)" % (r["module"], len(r["funcs"]), "" if len(r["funcs"]) == 1 else "s"),
        ),
    ):
        live = [r for r in rows if not r["allowed"]]
        print("\n== %s ==" % label)
        for r in live:
            print("   %s" % fmt(r))
        for r in rows:
            if r["allowed"]:
                print("   (allowed) %-34s %s" % (fmt(r), r["allowed"]))
        print("   %d unexplained, %d allowed" % (len(live), len(rows) - len(live)))
        if rows is res["orphan_status_keys"]:
            # The count's FILTER, printed beside it: which shapes were enumerated, and how many keys
            # each held. A "0 unexplained" over an unnamed population is the examined-nothing shape.
            print(
                "   shapes examined: " + " · ".join("%s ×%d" % (s, n) for s, n in res["examined_status_shapes"].items())
            )
    # ── SCAN 7 · divergent provenance — ADVISORY, and deliberately NOT in the --check sum ──────────
    #
    # The sibling scans gate because their FP rate was curated to 0 on a real population. This one's
    # was measured on a codebase containing exactly ONE true positive (PARTIAL-ADOPTION-DETECTION §4.1):
    # "0 false positives" over n=1 is encouraging, not established, and it is the number that decides
    # advisory-vs-gate. Gating on an unmeasured FP rate is the invariant-that-convicts-working-code
    # trap — a config read is often CORRECT. So this prints, names its population, and exits 0. The
    # tool's own comment above (scan 6: "reports without gating is the decorative half") is right about
    # a scan whose FP rate is KNOWN; promote this one to the sum when that number exists.
    rows = res["divergent_provenance"]
    live = [r for r in rows if not r["allowed"]]
    print("\n== one consumer, callers handing it the SAME parameter by DIFFERENT provenances (advisory) ==")
    for r in rows:
        tag = "(allowed) " if r["allowed"] else ""
        print("   %s%s  slot %r" % (tag, r["consumer"], r["slot"]))
        for p_ in r["provenances"]:
            print("       %-22s %s:%d" % (p_["kind"], p_["file"], p_["line"]))
        if r["allowed"]:
            print("       reason: %s" % r["allowed"])
    ep = res["examined_provenance"]
    print(
        "   %d flagged, %d allowed  ·  population: %d files · %d consumer(s) with 2+ callers · %d slot(s) compared"
        % (len(live), len(rows) - len(live), ep["files"], ep["consumers_with_2plus_callers"], ep["slots"])
    )
    print("\n== allowlist entries that excuse nothing (the suppression is spent) ==")
    for r in res["stale_allowlist"]:
        print("   %s[%r] — %s" % (r["list"], r["name"], r["reason"][:90]))
        if r.get("where"):
            print("      un-orphaned by a bare-name match in: %s" % ", ".join(r["where"]))
    print("   %d stale" % len(res["stale_allowlist"]))
    # ── ADVISORY BY DEFAULT, ENFORCEABLE ON REQUEST ────────────────────────────────────────────────
    #
    # A bare run always exits 0. `--check` exits 1 on anything unexplained, and that mode only became
    # honest once the allowlist was curated: on 2026-08-14 this reported 13 unexplained functions, every
    # one of which needed a human to decide whether it was a gap or a declarative constant. Failing CI
    # on that list would have trained people to silence it — the same defect one level up.
    #
    # After FOLLOWUPS §1 the count is 0 on both scans, so 0 is a floor worth defending: a NEW unexplained
    # orphan means something was just added and wired to nothing, which is precisely the class this
    # exists to catch and the moment it is cheapest to fix. The allowlist remains the escape hatch, and
    # every entry must state WHY — so silencing a finding costs a sentence of justification, not a flag.
    if "--check" in argv:
        # AN EMPTY POPULATION EXAMINED NOTHING. A tree with no scannable module (or a broken enumeration)
        # leaves every gated scan empty, so the sum below is 0 by construction, and "0 unexplained" would
        # be a verdict over nothing. The verdict object already reads this as NOT_RUN; `--check` agrees.
        if not _examined(res):
            print("\n✖ 0 findings examined — the scans saw no population, so this run gives no verdict")
            return 2
        # ⚠️ `orphan_modules` IS IN THIS SUM, and leaving it out was the first version of scan 6.
        # It printed its findings and `--check` still exited 0 — a scan that reports without gating,
        # which is the decorative half of the failure this tool exists to name. A finding nobody is
        # forced to answer is a finding that gets scrolled past.
        # ⚠️ NO `full_tree` GUARD HERE, AND I TRIED ONE FIRST. Scoping module orphans to a full-tree
        # scan looked like the right mirror of the staleness rule — but `main()` always calls `scan()`
        # with no root, so `full_tree` is unconditionally True at this point and the guard was DEAD:
        # a branch coverage cannot reach because nothing can make it false. Defensive code that cannot
        # execute is the same class of thing this tool reports; a fixture tree that should not be
        # judged says so through `ALLOW_MODULES`, which is visible, rather than through a condition
        # that silently never fires.
        n = sum(
            1
            for r in res["orphan_status_keys"]
            + res["orphan_functions"]
            + res["orphan_rendered"]
            + res["orphan_js"]
            + res["orphan_modules"]
            if not r["allowed"]
        )
        if n:
            print(
                "\n✖ %d unexplained — wire it, or allowlist it WITH A REASON in ALLOW_KEYS/ALLOW_FUNCS/ALLOW_MODULES"
                % n
            )
            return 1
        # A spent suppression REDS, at the same severity as an unwired function, and deliberately so:
        # its cost is not cosmetic. The entry names a symbol, so it pre-silences any FUTURE finding
        # that reuses that name — a landmine armed by tidiness. Deleting it is a one-line change the
        # wiring commit should have carried, which makes this the cheapest possible red to clear.
        # ⚠️ NO SECOND GATE HERE. An abandoned first fix also required `res["full_tree"]`, and it
        # survived the rewrite as dead belt-and-braces — a condition that can only ever SUPPRESS the
        # red, on a tool whose entire subject is suppressions nobody re-checks. The scoping lives in
        # scan(), where `applies` judges an entry only against the population its own scan enumerated.
        if res["stale_allowlist"]:
            print(
                "\n✖ %d allowlist entr%s excuse nothing — DELETE them; a spent suppression silences the "
                "next real finding that reuses the name"
                % (len(res["stale_allowlist"]), "y" if len(res["stale_allowlist"]) == 1 else "ies")
            )
            return 1
        print(
            "\n✓ 0 unexplained — every published key and public function is wired or explained,"
            " and every allowlist entry still excuses something"
        )
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
