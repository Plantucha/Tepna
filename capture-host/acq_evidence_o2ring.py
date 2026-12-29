# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""acq_evidence_o2ring — the O2Ring device ADAPTER for the Acquisition Evidence Contract.

Spec §9: the generic contract (`acq_evidence`) holds no protocol logic; device-specific code produces
the observations. This is that device code for the O2Ring STORED `.dat` path (Phase A). It is a PURE
NORMALIZER: the caller (`pull_session`) passes the facts it already computed — the inventory row, the
parsed trailer, the `verify()` result, the live-observed close duration — and this maps them into the
canonical envelope. It re-decodes nothing and re-hashes nothing (spec §12: one hashing system).

The §6 SEPARATION is the whole point here: `oxy_inventory`'s `VERIFIED` conflates "finalised" (a
COMPLETENESS fact, from the trailer) with "hash recorded" (a VALIDATION fact, from `verify`). This
adapter splits them back apart into the envelope's two independent axes.
"""

from __future__ import annotations

import math

from typing import Literal, TypeGuard

import acq_evidence as ae

_HEADER_LEN = 10
_TRAILER_LEN = 48
_RECORD_LEN = 3
# The O2Ring stored recording is one 3-byte record per second (SpO2, HR, motion) between a 10-byte
# header and a 48-byte trailer — the signal this envelope describes.
_SIGNAL = "spo2_hr_motion@1Hz"


def _start_ms(trailer: dict | None) -> float | None:
    """The ring's OWN recording-start stamp from a parsed trailer, or None when none is readable.

    ONE READING SERVES BOTH THE WORD AND THE FIELD. `clock_status_for_dat` says a device clock reached
    the artifact exactly when this returns a number, so the two can never disagree: a `device` word
    beside a null `start_time_ms` would name a clock the envelope does not carry.

    THREE SHAPES ARE REFUSED, each for its own reason. A non-number (a `None` the parser surfaced, or a
    string) is not a clock reading. A `bool` is refused although `isinstance(True, int)` holds, because
    `True` is a flag that happens to equal 1. A non-finite float cannot be a wall-clock instant. And
    `<= 0` is refused as ABSENCE-AS-A-VALUE (§∅): the stamp is a u32 the ring writes at T+8, so a zero
    there is the field never written rather than the ring recording at the 1970 epoch."""
    if not isinstance(trailer, dict):
        return None
    v = trailer.get("start_t_ms")
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    if not math.isfinite(v) or v <= 0:
        return None
    return float(v)


def _is_count(v) -> TypeGuard[int]:
    """A whole number. A bool is a flag, and the parser and `len` give an int for a count."""
    return isinstance(v, int) and not isinstance(v, bool)


#: The reason word for a live span whose last row is stamped before its first row. Both stamps are
#: the host clock's, so the host clock stepped back in the session and the two do not bound one stretch.
SPAN_REFUSED_CLOCK_SEAM = "clock-seam"


def clock_status_for_dat(trailer: dict | None) -> str:
    """The `clock_status` word for a stored `.dat` pull: `device`, or UNKNOWN when no stamp was read.

    AN ONBOARD RECORDING HAS NO HOST CLOCK, BY CONSTRUCTION. The ring writes those records to its own
    flash with nothing connected, so no host stamp ever touched them and no cross-check between two
    clocks can exist for those bytes — which is why `device+host` would be a false promise here. The
    ring's own clock IS demonstrably there: the trailer carries `start_t_ms` at T+8, a u32 the ring
    wrote itself, measured as a floating wall clock against the filename stamp over six stored files.
    `none` would deny a clock the bytes hold.

    When no trailer parsed, this path has read NO clock at all and says so. It does not fall back to
    `none`, which is a measured conclusion about BOTH clocks rather than an absence of measurement, and
    it does not guess from the transport. `acq_evidence_polar.clock_status_for_pull` decided this same
    question for the Polar pull, off the session directory the device named; this is that rule read off
    the ring's trailer instead."""
    return ae.CLOCK_DEVICE_ONLY if _start_ms(trailer) is not None else ae.UNKNOWN


def assemble_dat(
    inventory_row: dict,
    *,
    trailer: dict | None = None,
    verify_result=None,
    observed_duration_s: int | None = None,
    device_state: str | None = None,
    clock_status: str = ae.UNKNOWN,
    start_time_ms: float | None = None,
) -> ae.AcquisitionEvidence:
    """Normalize the O2Ring `.dat` acquisition facts into an `AcquisitionEvidence`.

    `inventory_row` is an `oxy_inventory.make_row` dict (device_id/session/state/size/sha256/path).
    `trailer` is `oxyii.parse_oxy_trailer(data)` or None. `verify_result` is an
    `oxy_transfer.VerifyResult` or None. `observed_duration_s` is the live path's close duration, if it
    saw the close (else None — UNKNOWN, never fabricated)."""
    size = inventory_row.get("size")
    path = inventory_row.get("path")

    # ── sample accounting (§8) — actual from the bytes on disk, expected from the trailer DECLARATION.
    # expected is UNKNOWN, never 0, when there is no trailer to declare it.
    sample_count = None
    if size is not None and size > _HEADER_LEN + _TRAILER_LEN:
        body = size - _HEADER_LEN - _TRAILER_LEN
        sample_count = body // _RECORD_LEN if body % _RECORD_LEN == 0 else None
    stored_s = trailer.get("total_seconds") if trailer else None
    expected_sample_count: int | Literal["UNKNOWN"] = stored_s if _is_count(stored_s) else ae.UNKNOWN

    duration_check = ae.DurationCheck.build(stored_s=stored_s, observed_s=observed_duration_s)

    # ── the trailer's own start stamp (§∅). A caller passing nothing is not asserting absence — it
    # simply holds nothing the trailer does not, and the stamp is right there in the bytes it already
    # parsed. An EXPLICIT value still wins: the live path may have co-observed the session open, which
    # is a host-disciplined instant rather than the ring's free-running clock.
    if start_time_ms is None:
        start_time_ms = _start_ms(trailer)

    # ── validation axis (§6): independent of completeness. Prefer an oxy_transfer.verify() result (the
    # D-w1 record-boundary walk, richest depth); fall back to the landed pull's oxy_inventory state
    # (§19 — adapt at the boundary, do not rewire the classifier). VERIFIED/COMMITTED were classified
    # clean at the coarser "size+finalised" depth, and the row's own `classified` field says whether
    # that holds for a COMMITTED row; FAILED is INVALID; anything else is UNKNOWN. ──
    if verify_result is not None:
        validation = ae.VALID if verify_result.ok else ae.INVALID
        validation_depth = verify_result.depth
    else:
        st = inventory_row.get("state")
        # ⚠️ The STATE WORD ALONE cannot carry this depth. COMMITTED says accepted into the night
        # tree; `classified` says what the classifier answered for these bytes. A size-complete pull
        # whose Format-A trailer never parsed is committed DELIBERATELY (`pull_session`) once a second
        # transfer reads the same bytes, so the pair COMMITTED + PARTIAL exists on disk, and "size+finalised" would then name a finalisation
        # nobody saw. An ABSENT `classified` means no classifier ran for the row, which leaves the
        # reading of the two clean words untouched — absent, never "finalised" (§∅).
        cl = inventory_row.get("classified")
        if st in ("VERIFIED", "COMMITTED") and cl in (None, "VERIFIED"):
            validation, validation_depth = ae.VALID, "size+finalised"
        elif st == "FAILED":
            validation, validation_depth = ae.INVALID, "size+finalised"
        else:
            validation, validation_depth = ae.UNKNOWN, None

    # ── completeness axis (§6): INDEPENDENT of validation. The finalisation trailer is the primary
    # completeness fact (the recording ended cleanly), but a finalised artifact whose stored duration
    # is SHORTER than the live-observed session is still a PARTIAL acquisition — the §6 VALID+PARTIAL
    # case: intact, hash-valid bytes that captured only part of what was observed. And a .dat can be
    # COMPLETE + INVALID (finalised but hash-mismatched). The two axes never collapse. ──
    # A LONGER artifact lost nothing: the live path saw only a part of the session. `duration_check` keeps
    # the difference and its sign, and the completeness word does not repeat it.
    #
    # NO TRAILER IS NOT A TRAILER THAT SAYS "NOT FINALISED". A caller that holds no trailer read no
    # finalisation flag, so this function has nothing to conclude from (invariant 1) and says UNKNOWN.
    # The one measured word it can still pass on is the inventory's: a row whose `state` or
    # `classified` reads PARTIAL was held against the device's own size or trailer by the classifier.
    #
    # THE BYTES ON DISK ARE HELD AGAINST THE TRAILER'S OWN COUNT. `total_seconds` is the ring's
    # sample count (`oxyii.parse_oxy_trailer`), at `_RECORD_LEN` bytes each between the header and the
    # trailer. A finalised trailer that declares 3600 over 1200 records read COMPLETE, with both
    # numbers in the same envelope. A body shorter than the declared records is a PARTIAL acquisition.
    # The test is on the bytes and not on `sample_count`, which is absent for a body with no whole grid.
    if not isinstance(trailer, dict):
        row_partial = "PARTIAL" in (inventory_row.get("state"), inventory_row.get("classified"))
        completeness = ae.PARTIAL if (row_partial and size) else ae.UNKNOWN
    elif not trailer.get("finalized"):
        completeness = ae.PARTIAL if size else ae.UNKNOWN
    elif duration_check.stored_is_short:
        completeness = ae.PARTIAL  # finalised artifact, but shorter than the observed session
    elif _is_count(size) and _is_count(stored_s) and size - _HEADER_LEN - _TRAILER_LEN < stored_s * _RECORD_LEN:
        completeness = ae.PARTIAL  # finalised artifact, but fewer bytes than its trailer declares
    else:
        completeness = ae.COMPLETE

    # ── decode gaps (§8): the record-boundary walk proved the grid whole ⇒ 0; otherwise UNKNOWN, never
    # a fabricated count. Transport gaps are a LIVE-stream concept; for a stored file pull they are
    # UNKNOWN here (the .dat does not carry the original recording's BLE gap accounting). ──
    decode_gaps: int | Literal["UNKNOWN"] = (
        0 if (validation == ae.VALID and validation_depth and "records" in validation_depth) else ae.UNKNOWN
    )
    transport_gaps: int | Literal["UNKNOWN"] = ae.UNKNOWN

    sha = None
    if verify_result is not None and verify_result.sha256:
        sha = verify_result.sha256
    elif inventory_row.get("sha256"):
        sha = inventory_row.get("sha256")

    end_time_ms = None
    if start_time_ms is not None and stored_s is not None:
        end_time_ms = start_time_ms + stored_s * 1000

    return ae.AcquisitionEvidence(
        session_id=inventory_row.get("session"),
        device_id=inventory_row.get("device_id"),
        source=ae.SOURCE_STORED_DAT,
        signal=_SIGNAL,
        start_time_ms=start_time_ms,
        end_time_ms=end_time_ms,
        clock_status=clock_status,
        sample_count=sample_count,
        expected_sample_count=expected_sample_count,
        duration_check=duration_check,
        transport_gaps=transport_gaps,
        decode_gaps=decode_gaps,
        device_state=device_state if device_state is not None else ae.UNKNOWN,
        artifact_path=path,
        artifact_size=size,
        artifact_sha256=sha,
        validation=validation,
        validation_depth=validation_depth,
        completeness=completeness,
        provenance={
            "inventory_state": inventory_row.get("state"),
            "attempt": inventory_row.get("attempt"),
        },
    )


def assemble_live(
    *,
    device_id: str | None,
    session_id: str | None,
    artifact_path: str | None,
    artifact_rows: int | None,
    start_time_ms: float | None = None,
    instance_start_time_ms: float | None = None,
    resumed: bool = False,
    clock_status: str = ae.UNKNOWN,
    clock_offset=None,
    device_state: str | None = None,
    stopped_cleanly: bool | None = None,
    ppg_grid: dict | None = None,
    ppg_ledger: dict | None = None,
    last_row_ms: float | None = None,
    ended: str | None = None,
) -> ae.AcquisitionEvidence:
    """Normalize a LIVE O2Ring session (the OXYFRAME/BLE path) into an `AcquisitionEvidence`.

    Spec §10 requires BOTH O2Ring paths and forbids merging them into one indistinguishable source —
    this is the live half, `assemble_dat` is the stored half, and they differ in `source` so a reader
    can always tell which one produced a night.

    ⚠️ THE GAP FIELDS ARE DELIBERATELY UNKNOWN, and that is a correctness decision rather than a gap in
    this function. The live path DOES carry rich gap accounting — but it belongs to the **PPG stream**
    (`O2PpgGrid`/`O2PpgFrameLedger`), while the artifact this envelope describes is the **1 Hz SpO2
    CSV**, a DIFFERENT stream from the same device. Reporting PPG grid gaps as this artifact's
    `transport_gaps` would attribute one stream's losses to another's file — a fabricated measurement
    wearing the shape of a real one, which is precisely what §8 forbids. The PPG figures are carried in
    `provenance` under their own name so nothing is lost and nothing is misattributed.

    `artifact_rows` is the row count the writer actually wrote — the honest sample count for THIS file.
    A live session that streamed nothing leaves a header-only file (the caller discards those), so a
    zero row count here is a real measurement, not an absence.

    ⚠️ TWO STARTS EXIST AND THEY ARE DIFFERENT QUANTITIES, the Polar twin's rule applied to this rail.
    `start_time_ms` dates the ARTIFACT and is `Spo2CsvWriter.first_row_ms` — when the first row landed
    in this CSV. `instance_start_time_ms` is when the capture process began, and it travels in
    `provenance` under that name only. Feeding the session start into `start_time_ms` is part (a) of
    residue `2026-09-22-filename-stamp-still-wrong-for-other-consumers`: `capture.py` takes
    `started = _now()` before it connects, every ring filename derives from that one value, and the
    envelope beside the file is exactly what a reader turns to when it distrusts the filename stamp.
    Here it ALSO moved `end_time_ms`, which is derived as `start + rows * 1000`, so a late first row
    shifted the whole reported span rather than one field of it.

    ⚠️ A RESUMED ARTIFACT HAS NO KNOWN START OR SAMPLE COUNT. `Spo2CsvWriter` reopens the same path in
    append mode at `rows=0`, so on a resume both quantities describe THIS instance while the file also
    holds the earlier session's rows. Reporting either would state a start after the file began and a
    count smaller than the artifact, so both are `None` (§∅: absent, never a convenient number) and the
    instance's own figures travel in `provenance` as `rows_this_instance` and `instance_start_time_ms`,
    which is what they actually measure. `end_time_ms` follows: it cannot survive the start.

    ⚠️ THE END IS THE LAST LANDED ROW, NEVER `start + rows * 1000`. The count holds one row per
    second only while every second lands. A stall inside one episode leaves the count short of the
    span, so the derived end sat before the file's last row by the length of every stall. `last_row_ms`
    is `Spo2CsvWriter.last_row_ms`, and the end is that stamp plus the one second its row covers. A
    caller that passes no last stamp gets no end (§∅). The span between the two observed stamps is the
    duration this envelope observed, and `duration_check` carries it."""
    # ── validation (§6): the live path verifies no bytes — it writes them. There is no hash, no
    # re-read, no trailer. Claiming VALID would assert a check nobody ran, so validation is UNKNOWN
    # unless a caller supplies a verdict from an actual check. This is the honest asymmetry with the
    # stored path, where `verify()` really does re-read the file. ──
    validation, validation_depth = ae.UNKNOWN, None

    # ── completeness (§6), INDEPENDENT of validation. A live capture is COMPLETE when the session
    # ended on its own terms and rows were written; an interrupted one is PARTIAL. Without a
    # clean-stop signal we say UNKNOWN rather than guessing from row count alone — a long session and
    # a truncated one both have many rows. A resumed file is not COMPLETE by this instance, which
    # did not see its beginning: the Polar rail gives UNKNOWN for the same facts, and this envelope
    # already reports no start and no count for such a file (#23724, E1). ──
    if stopped_cleanly is False:
        completeness = ae.PARTIAL
    elif stopped_cleanly is True and artifact_rows and not resumed:
        completeness = ae.COMPLETE
    else:
        completeness = ae.UNKNOWN

    # ── the artifact's own span, or nothing. A resumed file knows neither end of it (see the
    # docstring). The end is OBSERVED, the last landed row plus the one second it covers. ──
    artifact_start = None if resumed else start_time_ms
    sample_count = None if resumed else artifact_rows
    end_time_ms = None
    observed_s = None
    # A LAST ROW BEFORE THE FIRST ROW IS A CLOCK SEAM, and a seam refuses (owner ruling 2026-09-17).
    # It gave an end before the start and a negative observed duration under the source `observed`.
    span_refused = None
    if artifact_start is not None and last_row_ms is not None:
        if last_row_ms < artifact_start:
            span_refused = SPAN_REFUSED_CLOCK_SEAM
        else:
            end_time_ms = last_row_ms + 1000  # the CSV is 1 Hz, so its last row covers one second
            observed_s = round((end_time_ms - artifact_start) / 1000)

    return ae.AcquisitionEvidence(
        session_id=session_id,
        device_id=device_id,
        source=ae.SOURCE_LIVE,
        signal=_SIGNAL,
        start_time_ms=artifact_start,  # the FILE's first row, never the session's start (see above)
        end_time_ms=end_time_ms,
        clock_status=clock_status,
        clock_offset=clock_offset if clock_offset is not None else ae.ClockOffset.unknown(),
        sample_count=sample_count,
        # no independent expectation exists for a live stream of unknown duration (§8: UNKNOWN, not 0)
        expected_sample_count=ae.UNKNOWN,
        # nothing declares a duration for a live session the way a .dat trailer does, but the span
        # between the first and the last landed row is observed
        duration_check=ae.DurationCheck.build(stored_s=None, observed_s=observed_s),
        transport_gaps=ae.UNKNOWN,  # see the docstring — the PPG grid's gaps are NOT this file's
        decode_gaps=ae.UNKNOWN,
        device_state=device_state if device_state is not None else ae.UNKNOWN,
        artifact_path=artifact_path,
        artifact_size=None,  # the caller has not stat'ed it; None, never 0 (§5)
        artifact_sha256=None,  # the live path computes no hash (§12 — never invent a second one)
        validation=validation,
        validation_depth=validation_depth,
        completeness=completeness,
        provenance={
            # PPG-stream accounting, named as such so it can never be read as this artifact's gaps
            "ppg_grid": ppg_grid,
            "ppg_ledger": ppg_ledger,
            "stopped_cleanly": stopped_cleanly,
            # why the session ended (`session_end`), None from a caller that does not say
            "ended": ended,
            # WHEN THE PROCESS BEGAN, which is not when the artifact did — the quantity the filename
            # stamp also carries, kept under the name that says what it measures
            "instance_start_time_ms": instance_start_time_ms,
            "resumed": resumed,
            # what `sample_count` cannot say on a resume: the rows THIS instance wrote
            "rows_this_instance": artifact_rows,
            # why `end_time_ms` and the observed duration are absent beside two stamps; None otherwise
            "span_refused": span_refused,
        },
    )
