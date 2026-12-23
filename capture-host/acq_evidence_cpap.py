# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""acq_evidence_cpap — the CPAP device ADAPTER for the Acquisition Evidence Contract (Phase B).

Spec §9: the generic contract (`acq_evidence`) holds no protocol logic; device-specific code produces
the observations. This is that device code for the AS11 CPAP, and — like `acq_evidence_o2ring` — it is
a PURE NORMALIZER. It re-decodes nothing, re-hashes nothing (§12: one hashing system), and TOUCHES
NOTHING it reads: every fact here is already stored by a landed module, and this maps those facts into
the canonical envelope.

WHAT IT CONSUMES (all pre-existing stores, none modified):
  cpap_record.RawRecordSink   the durable append-only JSONL raw record — INV9's authoritative copy, and
                              therefore THE artifact this envelope describes for a live session.
  cpap_ingest.GapCounters     forensic frame accounting (§8) — kept as CATEGORIES, never a percentage.
  cpap_edf_writer.EdfSink     the DERIVED BRP.edf. Recorded in `provenance`, never as the artifact:
                              conflating a derived file with the authoritative record would invert INV9.
  cpap_supervisor.Decision    FGState / LastTherapyUseDateTime observations, read from SESSIONDETECT.csv
                              if present and UNKNOWN if absent (§5 — an unread supervisor is not "Standby").
  cpap_spool                  the committed-round ledger + cursors, for the STORED path.

TWO SOURCES, NEVER MERGED (§10's rule, applied to CPAP): a LIVE BLE stream and a STORED spool pull are
different acquisitions with different evidence, so they get different assemblers and different `source`
values. `assemble_live` describes what streamed; `assemble_spool` describes what was pulled from the
device's own spool.

THE DURATION_CHECK ANALOG (lead-ratified): the O2Ring compares the `.dat` trailer's `total_seconds`
DECLARATION against the live-observed close duration. CPAP's parallel is the device's own
`MachineMetrics.LastTherapyUseDateTime` — a device-authored verdict on when therapy ended, independent
of anything the host observed. So the device-declared session length is `stored_s` and the streamed
duration is `observed_s`, and their disagreement is a first-class field rather than a silent
reconciliation. Same vocabulary, same sign convention (`delta_s = stored_s - observed_s`).
"""

from __future__ import annotations

from typing import Literal

import acq_evidence as ae

# The live BRP stream is flow + mask pressure at 25 Hz (40 ms), fixed by the AS11 BRP layout.
SIGNAL_BRP = "flow_pressure@25Hz"

# Validation depths — what the validation ACTUALLY checked, never a bare boolean (the §6 discipline).
DEPTH_JSONL_CLOSED = "jsonl+closed"  # the raw record was flushed, fsynced and closed cleanly
DEPTH_SPOOL_PROMOTE = "sha256+promote"  # every committed round was re-read and sha-verified by promote()


def _counter(summary: dict | None, *keys: str) -> int | Literal["UNKNOWN"]:
    """Sum the named gap categories, or UNKNOWN when there is no accounting at all (§5/§8: absent
    accounting is UNKNOWN, never a fabricated 0 — 0 means "counted, and none happened")."""
    if not summary:
        return ae.UNKNOWN
    # ⚠️ A KEY PRESENT-BUT-None IS UNMEASURED, AND `or 0` ERASED THAT. This read
    # `int(summary.get(k) or 0)`, so a category with no detector contributed 0 — and by this function's
    # OWN contract above, 0 means "counted, and none happened". `transport_gaps` is
    # `overflow + post_drop_tail`, and with `post_drop_tail` unmeasured the surface published a forensic
    # category as though transport loss had been looked for and found to be zero. That is the §∅ failure
    # at the evidence layer: an absence wearing the shape of a measurement, and worse than a missing
    # field because a missing field is visible.
    #
    # One unmeasured term makes the SUM unmeasured — a partial total published as a total is the same
    # lie in smaller print.
    vals = [summary.get(k) for k in keys]
    if any(v is None for v in vals):
        return ae.UNKNOWN
    return sum(int(v or 0) for v in vals)


# ── the CPAP live rail's own clock word ────────────────────────────────────────────────────────────
# DERIVED FROM THE RECORD'S CONTENT, never from its transport — `acq_evidence_polar`'s rule, for the
# reason that module measured: a transport-keyed rule claims a device clock the artifact may not hold.
# `cpap_record.RawRecordSink.on_batch` writes `device_start` VERBATIM beside `host_wall` and
# `host_mono` on every batch (INV3/INV4), so the record's own facts decide the word: whether any batch
# carried a device stamp, and whether any batch was written at all.
#
# This does NOT contradict the `clock_offset` note in `assemble_live` ("this adapter measures no
# clocks"). That line is about MEASURING the two clocks against each other, which stays the caller's
# job. This names WHICH clocks stamped the artifact, which is a property of the artifact itself.
def clock_status_for(raw_facts: dict | None) -> str:
    """The `clock_status` word for one live CPAP acquisition, read off its raw record's own facts.

    Measured 2026-10-25: `cpap_stream._emit_acq_evidence` named every other derived field and left this
    one at `assemble_live`'s `UNKNOWN` default. So every live CPAP envelope the box has written declares
    an unknown clock while the same call hands the envelope a MEASURED offset between the two clocks it
    will not name. The same defect as the ring's stored path (#3906), on the rail that holds the most
    evidence of a second clock.

    ∅ AN ABSENT `records` IS NOT `0`. A facts dict that does not state its batch count cannot tell
    "nothing streamed" from "not measured", so it reads UNKNOWN rather than `none`."""
    facts = raw_facts or {}
    records = facts.get("records")
    if not isinstance(records, int):
        return ae.UNKNOWN
    if records == 0:
        # The header line carries no stamp of either kind, so neither clock reached the artifact.
        return ae.CLOCK_NONE
    return ae.CLOCK_DEVICE_AND_HOST if facts.get("first_device_start") is not None else ae.CLOCK_HOST_ONLY


def assemble_live(
    raw_facts: dict,
    *,
    counters: dict | None = None,
    edf_path: str | None = None,
    device_state: str | None = None,
    clock_status: str = ae.UNKNOWN,
    start_time_ms: float | None = None,
    observed_duration_s: int | None = None,
    device_declared_duration_s: int | None = None,
    observed_interval_ms: float | None = None,
    requested_interval_ms: float | None = None,
    artifact_sha256: str | None = None,
    artifact_valid: bool | None = None,
    stopped_cleanly: bool | None = None,
    clock_offset: ae.ClockOffset | None = None,
    continuity: dict | None = None,
    events: dict | None = None,
) -> ae.AcquisitionEvidence:
    """Normalize one LIVE CPAP BLE streaming session into an `AcquisitionEvidence`.

    `raw_facts` is `cpap_record.RawRecordSink.acq_facts()` (session_id/device_id/path/records/closed).
    `counters` is `cpap_ingest.GapCounters.summary()`. `device_declared_duration_s` is the device's own
    LastTherapyUseDateTime-derived session length; `observed_duration_s` is what actually streamed —
    passing only one is fine and yields no comparison rather than a fabricated agreement."""
    facts = raw_facts or {}

    # ── sample accounting (§8). `samples_ok` is what the sinks actually received. The expectation is
    # derivable ONLY from an observed duration AND the device's own observed interval — never from the
    # REQUESTED nominal rate (cpap_stream §2: the observed interval is authoritative). Missing either
    # ⇒ UNKNOWN, never 0. ──
    sample_count = None
    if counters and counters.get("samples_ok") is not None:
        sample_count = int(counters["samples_ok"])
    expected_sample_count: int | Literal["UNKNOWN"] = ae.UNKNOWN
    if observed_duration_s is not None and observed_interval_ms:
        expected_sample_count = int(observed_duration_s * 1000 / observed_interval_ms)

    duration_check = ae.DurationCheck.build(stored_s=device_declared_duration_s, observed_s=observed_duration_s)

    # ── gap accounting (§8): forensic CATEGORIES, so a reader can tell WHY it is incomplete. Transport
    # loss is the queue overflow plus the post-drop tail; decode loss is the malformed frames. A FOREIGN
    # frame is deliberately NEITHER — it was never ours (GapCounters.total_lost draws the same line). The
    # untruncated summary rides in `provenance`, so nothing is lost to this projection.
    #
    # ⚠️ IT WAS STRUCTURALLY 0 HERE — both of its terms were dead — and a reader took that as "no
    # transport loss occurred". UNKNOWN said the category was not measured, which was the true
    # statement. `post_drop_tail` NOW HAS A WRITER on a live BLE stream — the transport's own drop
    # probe (`cpap_ingest.note_link_down_frame`).
    #
    # ⚠️ `overflow` STILL HAS NONE, AND THIS COMMENT CLAIMED IT DID. Its only writer is
    # `BoundedIngestQueue`, which no non-test module creates, so the claim named a measurement the
    # production pump never makes. `GapCounters.overflow` now carries that absence as None, so
    # `_counter` reports this whole CATEGORY as UNKNOWN until a queue counts. A number here measures
    # both halves; UNKNOWN names at least one half nobody looked at (residue
    # 2026-11-08-cpap-transport-overflow-has-no-live-writer). ──
    transport_gaps = _counter(counters, "overflow", "post_drop_tail")
    decode_gaps = _counter(counters, "malformed")

    # ── validation axis (§6), independent of completeness. An explicit caller verdict wins; otherwise a
    # cleanly-closed record is VALID at the depth that names what that actually proves. An UNCLOSED
    # record is UNKNOWN, never INVALID: a torn tail is repaired on the next open, so concluding
    # "invalid" from "not closed" would be exactly the §5 negative conclusion from missing information. ──
    if artifact_valid is not None:
        validation = ae.VALID if artifact_valid else ae.INVALID
        validation_depth = DEPTH_JSONL_CLOSED
    elif facts.get("closed") is True:
        validation, validation_depth = ae.VALID, DEPTH_JSONL_CLOSED
    else:
        validation, validation_depth = ae.UNKNOWN, None

    # ── completeness axis (§6), INDEPENDENT of validation. Any KNOWN loss makes the acquisition PARTIAL
    # however valid the bytes are (the VALID+PARTIAL case). `sink_errors` counts batches that reached the
    # bus but not the durable record — INV9 loss, so it is completeness evidence here even though
    # GapCounters keeps it out of `total_lost`. A device/host duration disagreement is the same finding
    # from the other direction. With no accounting and no clean-stop signal we say UNKNOWN. ──
    lost = 0
    if counters:
        # ⚠️ SUM ONLY THE MEASURED CATEGORIES, and name the rest below. This read
        # `int(counters.get("total_lost") or 0) + int(counters.get("sink_errors") or 0)` — the SAME `or 0`
        # `_counter` was fixed to refuse at the top of this file, where the contract is stated plainly: 0
        # means "counted, and none happened".
        #
        # An absent category contributes NOTHING here rather than a fabricated zero, and goes into
        # `unmeasured_loss` instead — which is what keeps it out of COMPLETE. Note the asymmetry on
        # purpose: a MEASURED loss still makes the acquisition PARTIAL even while another category is
        # unmeasured, because known loss is a finding and should not be downgraded to UNKNOWN by its
        # neighbour's absence. PARTIAL plus a named unmeasured category says more than UNKNOWN does.
        # `stalls` JOINS THE SUM for the same reason `sink_errors` did: GapCounters keeps it out of
        # `total_lost` (it counts stall events on the device clock, not frames), and a measured loss
        # that no axis reads is a measurement thrown away. Without this line a session with a detected
        # stall, a clean stop and nothing else wrong would stamp COMPLETE — the `sink_errors` defect
        # recorded below, reappearing in the field that just gained a writer.
        lost = sum(
            int(v)
            for v in (counters.get("total_lost"), counters.get("sink_errors"), counters.get("stalls"))
            if v is not None
        )
    # ∅ COMPLETE IS A CLAIM ABOUT EVERY LOSS CATEGORY (ABSENCE-SURVEY aa1146c0a994; ruled 2026-10-05 for the
    # owner). `lost_coverage_missing` names the categories `total_lost` does not measure, and a category
    # nothing measures is absence — neither a discontinuity to refuse nor reduced coverage to annotate. So
    # COMPLETE needs that list present and EMPTY and `total_lost` present; otherwise the acquisition is
    # UNKNOWN, with the unmeasured categories named in provenance. Both of the categories that had no
    # writer now have one — `stalls` from the continuity tracker (#3700) and `post_drop_tail` from the
    # transport's drop probe — so a live session on the production pump can finally reach COMPLETE,
    # and it reaches it by measuring every category rather than by the list going quiet.
    unmeasured_loss: list[str] = []
    if counters:
        if counters.get("total_lost") is None:
            unmeasured_loss.append("total_lost")
        # 🔴 `sink_errors` BELONGS IN THIS LIST AND WAS MISSING FROM IT. The survey row this block cites
        # (ABSENCE-SURVEY `aa1146c0a994`, `kind: aggregate-over-absence`) is marked **fixed**, and its own
        # remedy names `total_lost` and `lost_coverage_missing` — not `sink_errors`. So one of the three
        # categories the completeness axis depends on kept fabricating: with `total_lost` present at 0,
        # `lost_coverage_missing` present and EMPTY, a clean stop and `sink_errors` None, `unmeasured_loss`
        # came out empty and the acquisition was stamped **COMPLETE** — a claim about every loss category,
        # earned without measuring one. `sink_errors` counts batches that reached the bus but not the
        # durable record (INV9 loss), which is the category least likely to have a writer and the most
        # consequential to miss.
        if counters.get("sink_errors") is None:
            unmeasured_loss.append("sink_errors")
        missing_cov = counters.get("lost_coverage_missing")
        if isinstance(missing_cov, list):
            unmeasured_loss.extend(str(c) for c in missing_cov)
        else:
            unmeasured_loss.append("lost_coverage_missing")
        # `stalls` joins the loss sum above for the reason `sink_errors` does, so an absent `stalls` is
        # named too — once, when `lost_coverage_missing` has not already named it.
        if counters.get("stalls") is None and "stalls" not in unmeasured_loss:
            unmeasured_loss.append("stalls")
    if lost or stopped_cleanly is False or duration_check.agrees is False:
        completeness = ae.PARTIAL
    elif stopped_cleanly is True and counters and not unmeasured_loss:
        completeness = ae.COMPLETE
    else:
        completeness = ae.UNKNOWN

    end_time_ms = None
    if start_time_ms is not None and observed_duration_s is not None:
        end_time_ms = start_time_ms + observed_duration_s * 1000

    return ae.AcquisitionEvidence(
        session_id=facts.get("session_id"),
        device_id=facts.get("device_id"),
        source=ae.SOURCE_LIVE,
        signal=SIGNAL_BRP,
        start_time_ms=start_time_ms,
        end_time_ms=end_time_ms,
        clock_status=clock_status,
        # v1.1.0 — carried, never derived here: this adapter measures no clocks. An absent measurement
        # is the honest-absence record, not a zero (§5).
        clock_offset=clock_offset if clock_offset is not None else ae.ClockOffset.unknown(),
        sample_count=sample_count,
        expected_sample_count=expected_sample_count,
        duration_check=duration_check,
        transport_gaps=transport_gaps,
        decode_gaps=decode_gaps,
        device_state=device_state if device_state is not None else ae.UNKNOWN,
        artifact_path=facts.get("path"),
        artifact_size=facts.get("size"),
        artifact_sha256=artifact_sha256,
        validation=validation,
        validation_depth=validation_depth,
        completeness=completeness,
        provenance={
            # the UNPROJECTED accounting — `transport_gaps`/`decode_gaps` are a lossy view of this
            "gap_counters": counters,
            # the loss categories nothing measured — why `completeness` cannot be COMPLETE (§∅)
            "unmeasured_loss": unmeasured_loss,
            # the DERIVED artifact, never confused with the authoritative record above (INV9)
            "edf_artifact": edf_path,
            "records": facts.get("records"),
            "observed_interval_ms": observed_interval_ms,
            "requested_interval_ms": requested_interval_ms,
            "stopped_cleanly": stopped_cleanly,
            # INV8 (cpap_continuity): `{continuity_status, continuity_gap_ms}` for the session this
            # envelope describes, or None when no tracker was wired. Beside `stopped_cleanly` because
            # they answer adjacent questions — HOW this session ended, and whether the one that
            # followed a drop was verified to have lost nothing. Never defaulted (§∅).
            "continuity": continuity,
            # cpap_events: the device's own session-boundary witness (`_ZLE` edges, TherapyStart/Stop)
            # beside the trigger's marks and their deltas, or None when no recorder was wired (§∅).
            "events": events,
        },
    )


def assemble_spool(
    rows: list,
    *,
    device_id: str | None = None,
    session_id: str | None = None,
    device_state: str | None = None,
    clock_status: str = ae.UNKNOWN,
    committed_dir: str | None = None,
    clock_offset: ae.ClockOffset | None = None,
) -> ae.AcquisitionEvidence:
    """Normalize a STORED spool acquisition — the device's own spooled data, pulled over BLE — from its
    committed ledger rows (`cpap_spool.committed_rows`). Never merged with the live source (§10).

    Each committed row is already sha-verified: `cpap_spool.promote` RE-READS the staged bytes and
    refuses on mismatch, so a row's presence IS the validation evidence. This reads the ledger and
    computes nothing over the artifact bytes.

    ONE LEDGER HOLDS MANY SPOOL TYPES, and each type has its own cursor (board #19366, N1). The
    completeness is read from the last row of EACH type: one type that still has data pending makes
    the acquisition PARTIAL, whichever type wrote the last line. `signal` is the type when the ledger
    holds one, and None when it holds more: `provenance["by_type"]` names them. A row with no
    `spool_type` belongs to every type, as it does in `cpap_spool.last_committed_cursor`.

    `artifact_size` is the bytes of the STORE, the sum over every committed round. It is not the
    length of the data. The device serves a longer body at a cursor that it served before (N4), so
    two rounds of one type and one start cursor hold the same span twice. `provenance
    ["bytes_last_round_per_cursor"]` counts each such group once, by its last round."""
    rows = list(rows or [])

    # ── an empty ledger is UNKNOWN on every axis — not an empty, complete, valid acquisition (§5). ──
    if not rows:
        return ae.AcquisitionEvidence(
            session_id=session_id,
            device_id=device_id,
            source=ae.SOURCE_STORED_SPOOL,
            signal=None,
            start_time_ms=None,
            end_time_ms=None,
            clock_status=clock_status,
            clock_offset=clock_offset if clock_offset is not None else ae.ClockOffset.unknown(),
            sample_count=None,
            expected_sample_count=ae.UNKNOWN,
            duration_check=ae.DurationCheck.build(stored_s=None, observed_s=None),
            transport_gaps=ae.UNKNOWN,
            decode_gaps=ae.UNKNOWN,
            device_state=device_state if device_state is not None else ae.UNKNOWN,
            artifact_path=committed_dir,
            artifact_size=None,
            artifact_sha256=None,
            validation=ae.UNKNOWN,
            validation_depth=None,
            completeness=ae.UNKNOWN,
            provenance={"rounds": 0, "committed_cursor": None},
        )

    last = rows[-1]
    # ∅ THE `or 0` HERE IS CORRECT, AND THE REASON IS A PROPERTY OF THE WRITER, NOT A PREFERENCE.
    # Asked alongside the `sink_errors` fix above (2026-10-05): is an absent `bytes` an unmeasured
    # category, as `sink_errors` was, or a legitimate 0-contribution?
    #
    # It is a legitimate 0. `bytes` has exactly ONE writer — `cpap_spool.py:179` builds every round record
    # as `{"from": …, "bytes": len(data), "sha256": …, "status": …}` — and it is set unconditionally from
    # `len(data)`. So there is no "no detector" state for it to be confused with: a 0 means a round that
    # carried no bytes, which is counted and real, and that is exactly the distinction `_counter`'s
    # contract turns on. `sink_errors` differed because it CAN have no writer at all.
    #
    # ⚠️ WHAT WOULD CHANGE THIS ANSWER, so the next reader does not have to re-derive it: a second writer
    # of the round record, or any path that omits `bytes`. Then an absent field would mean "nobody
    # counted" and this sum would start fabricating, exactly as line 146 did.
    # `test_the_round_record_ALWAYS_CARRIES_bytes_which_is_why_or_0_is_safe_here` pins that premise, so
    # such a change fails a test instead of silently turning this into an absence-over-aggregate.
    total_bytes = sum(int((r.get("round") or {}).get("bytes") or 0) for r in rows)
    # The last round of each (type, start cursor). A later round of one group replaces the earlier one
    # in this count, and it changes nothing in `total_bytes`.
    last_of_cursor: dict[tuple, int] = {}
    for r in rows:
        rnd = r.get("round") or {}
        last_of_cursor[(r.get("spool_type"), rnd.get("from"))] = int(rnd.get("bytes") or 0)

    # ── completeness comes from the DEVICE's own end-of-data verdict, which is exactly what the spool
    # status carries: NO_MORE_DATA is the device saying it has served everything from the cursor.
    # MORE_DATA_PENDING is an explicitly incomplete acquisition, and anything else is UNKNOWN. ──
    #
    # ONE VERDICT FOR EACH TYPE. The last row of the ledger speaks for its own type only. A ledger of
    # type A at MORE_DATA_PENDING and then type B at NO_MORE_DATA read COMPLETE here, because type B
    # wrote the last line. A type that is known to be incomplete decides before a status that nobody
    # can read: the acquisition is then PARTIAL, and that is a measured fact.
    status = (last.get("round") or {}).get("status")
    types = list(dict.fromkeys(r.get("spool_type") for r in rows if r.get("spool_type") is not None))
    by_type = []
    for spool_type in types or [None]:
        row = [r for r in rows if r.get("spool_type") in (None, spool_type)][-1]
        by_type.append(
            {
                "spool_type": spool_type,
                "status": (row.get("round") or {}).get("status"),
                "committed_cursor": row.get("committed_cursor"),
                "round_seq_last": row.get("round_seq"),
            }
        )
    statuses = [t["status"] for t in by_type]
    if "MORE_DATA_PENDING" in statuses:
        completeness = ae.PARTIAL
    elif all(st == "NO_MORE_DATA" for st in statuses):
        completeness = ae.COMPLETE
    else:
        completeness = ae.UNKNOWN

    return ae.AcquisitionEvidence(
        session_id=session_id if session_id is not None else last.get("session"),
        device_id=device_id if device_id is not None else last.get("device"),
        source=ae.SOURCE_STORED_SPOOL,
        signal=types[0] if len(types) == 1 else None,
        start_time_ms=None,  # cursors are VERBATIM device stamps; localising them is the consumer's
        end_time_ms=None,  # step, not this assembler's (Clock Contract — no second clock model, §7)
        clock_status=clock_status,
        clock_offset=clock_offset if clock_offset is not None else ae.ClockOffset.unknown(),
        # a spool round is a BYTE transfer, not a frame stream: there is no sample count to report and
        # no gap accounting to project. UNKNOWN, never 0 (§8).
        sample_count=None,
        expected_sample_count=ae.UNKNOWN,
        duration_check=ae.DurationCheck.build(stored_s=None, observed_s=None),
        transport_gaps=ae.UNKNOWN,
        decode_gaps=ae.UNKNOWN,
        device_state=device_state if device_state is not None else ae.UNKNOWN,
        artifact_path=committed_dir,
        artifact_size=total_bytes,
        # NO combined hash: each round carries its own, and inventing one over the set would be the
        # second hashing system §12 forbids. The per-round shas are in `provenance` instead.
        artifact_sha256=None,
        validation=ae.VALID,
        validation_depth=DEPTH_SPOOL_PROMOTE,
        completeness=completeness,
        provenance={
            "rounds": len(rows),
            "committed_cursor": last.get("committed_cursor"),
            "round_seq_last": last.get("round_seq"),
            "round_sha256": [(r.get("round") or {}).get("sha256") for r in rows],
            "status": status,
            "by_type": by_type,
            "bytes_last_round_per_cursor": sum(last_of_cursor.values()),
        },
    )
