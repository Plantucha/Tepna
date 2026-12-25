# tepna-capture — tests/test_acq_evidence_cpap.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""acq_evidence_cpap — the CPAP adapter for the Acquisition Evidence Contract (Phase B).

The three contract invariants are tested as PLANTED CONTROLS, not as incidental assertions: each one
names a value the adapter must NOT produce, so the test fails if the invariant is ever quietly relaxed.

  §5  UNKNOWN ≠ ABSENT      — absent accounting is UNKNOWN, never 0. `0` means "counted, none happened".
  §6  VALID ≠ COMPLETE      — the two axes are asserted in all four combinations, never collapsed.
  §4  ACQUISITION ≠ SCIENCE — nothing here reads or writes an evidence tier.

Plus the §18 EXECUTION WITNESS: the envelope is assembled by the real pump on the real production
seam (ARMED → TRIGGERED → SIDE EFFECT → ARTIFACT → ACQUISITION EVIDENCE), not merely by calling the
assembler directly — including on the interrupted path, which is when it matters most.
"""

import asyncio
import logging
import collections
import json
import types
import math

import acq_evidence as ae
import acq_evidence_cpap as cpap
import as11_link as L
import cpap_edf
import cpap_record
import cpap_stream as CS
import pytest

PAIR_KEY = b"K" * 32
NONCE = bytes.fromhex("00112233445566778899aabbccddeeff")


def _facts(**over):
    f = {
        "session_id": "20260825T013000Z-abc123",
        "device_id": "AS11-01",
        "path": "/tmp/cpap-raw-x.jsonl",
        "records": 42,
        "closed": True,
        "size": 8192,
        "first_device_start": None,
    }
    f.update(over)
    return f


def _counters(**over):
    c = {
        "frames_ok": 100,
        "samples_ok": 5000,
        "foreign_stream": 0,
        "malformed": 0,
        "overflow": 0,
        "stalls": 0,
        "post_drop_tail": 0,
        "sink_errors": 0,
        "total_lost": 0,
        # every loss category measured: the state in which COMPLETE is earned (cpap_ingest summary shape)
        "lost_coverage_missing": [],
    }
    c.update(over)
    return c


def test_the_FIXTURE_dict_above_INVENTS_NO_KEY_AND_OMITS_NO_LOSS_CATEGORY():
    """🔴 WHY THIS SUITE COULD NOT SEE THE DEFECT. Nearly every test here drives `assemble_live`
    from `_counters()`, a hand-built dict. It has carried `"overflow": 0` since it was written, so the
    suite asserted on a measured overflow that `cpap_ingest` never produces, and a fabricated 0 read
    as a measurement through 94 green tests (residue
    2026-11-08-cpap-transport-overflow-has-no-live-writer).

    The dict stays, because most tests here want the fully-measured state COMPLETE needs. Two tests at
    the end of this file now drive the REAL record. This one pins the dict to that record, so a third
    source of truth cannot appear: no invented key, and no loss category left out. VALUES differ on
    purpose — the real default leaves three categories None, and this dict measures them."""
    import cpap_ingest

    real = cpap_ingest.GapCounters()
    published = set(real.summary())
    invented = sorted(set(_counters()) - published)
    assert not invented, f"keys the real record never publishes: {invented}"
    for name in real.lost_coverage:
        assert name in _counters(), f"a loss category the real record can leave unmeasured: {name}"


# ── §5 UNKNOWN ≠ ABSENT — the planted controls ─────────────────────────────────
def test_absent_gap_accounting_is_unknown_not_zero():
    """THE control for §5. With no counters at all the gap fields must be UNKNOWN — a 0 here would
    assert "we counted, and nothing was lost" about a stream nobody counted."""
    ev = cpap.assemble_live(_facts(), counters=None)
    assert ev.transport_gaps == ae.UNKNOWN and ev.decode_gaps == ae.UNKNOWN
    assert ev.transport_gaps != 0 and ev.decode_gaps != 0, "absent accounting must not read as zero loss"
    assert ev.sample_count is None, "no counters ⇒ no sample count; None, never 0"


def test_present_gap_accounting_of_zero_is_zero_not_unknown():
    """The mirror control: a real all-zero count is a MEASUREMENT and must stay 0. Without this, an
    adapter that returned UNKNOWN for everything would pass the test above."""
    ev = cpap.assemble_live(_facts(), counters=_counters())
    assert ev.transport_gaps == 0 and ev.decode_gaps == 0
    assert ev.sample_count == 5000


def test_expected_sample_count_is_unknown_without_an_observed_interval():
    ev = cpap.assemble_live(_facts(), counters=_counters(), observed_duration_s=600)
    assert ev.expected_sample_count == ae.UNKNOWN and ev.expected_sample_count != 0


def test_expected_sample_count_derives_from_the_observed_interval():
    """Derived from the DEVICE's observed interval, never the requested nominal (cpap_stream §2)."""
    ev = cpap.assemble_live(_facts(), counters=_counters(), observed_duration_s=600, observed_interval_ms=40)
    assert ev.expected_sample_count == 15000


def test_unobserved_device_state_is_unknown_not_standby():
    """An unread supervisor is UNKNOWN — never "the device was not in therapy" (§5)."""
    ev = cpap.assemble_live(_facts(), counters=_counters())
    assert ev.device_state == ae.UNKNOWN


def test_observed_device_state_is_carried_through():
    ev = cpap.assemble_live(_facts(), counters=_counters(), device_state="Therapy")
    assert ev.device_state == "Therapy"


def test_a_never_opened_record_is_unknown_not_valid_and_not_invalid():
    """`closed` False must not become INVALID: a torn or unwritten record is un-VERIFIED, and calling
    that "invalid" is precisely the §5 negative conclusion drawn from missing information."""
    ev = cpap.assemble_live(_facts(closed=False), counters=_counters())
    assert ev.validation == ae.UNKNOWN and ev.validation_depth is None
    assert ev.validation != ae.INVALID


# ── §6 VALIDATION ⟂ COMPLETENESS — all four combinations ───────────────────────
def test_valid_and_complete():
    ev = cpap.assemble_live(_facts(), counters=_counters(), stopped_cleanly=True)
    assert (ev.validation, ev.completeness) == (ae.VALID, ae.COMPLETE)
    assert ev.validation_depth == cpap.DEPTH_JSONL_CLOSED


def test_valid_but_partial_when_frames_were_lost():
    """The §6 case that matters: intact, cleanly-closed bytes describing an INCOMPLETE acquisition."""
    ev = cpap.assemble_live(_facts(), counters=_counters(overflow=7, total_lost=7), stopped_cleanly=True)
    assert (ev.validation, ev.completeness) == (ae.VALID, ae.PARTIAL)
    assert ev.transport_gaps == 7


def test_valid_but_partial_when_the_durable_sink_failed():
    """`sink_errors` is INV9 loss — the batch reached the bus but not the authoritative record. It is
    deliberately outside GapCounters.total_lost, so completeness must count it separately or a night
    that lost its durable copy would read COMPLETE."""
    ev = cpap.assemble_live(_facts(), counters=_counters(sink_errors=3), stopped_cleanly=True)
    assert ev.completeness == ae.PARTIAL


def test_invalid_but_complete():
    """A whole session whose artifact failed verification — INVALID + COMPLETE, never collapsed."""
    ev = cpap.assemble_live(_facts(), counters=_counters(), stopped_cleanly=True, artifact_valid=False)
    assert (ev.validation, ev.completeness) == (ae.INVALID, ae.COMPLETE)


def test_unknown_and_unknown():
    ev = cpap.assemble_live(_facts(closed=False), counters=None)
    assert (ev.validation, ev.completeness) == (ae.UNKNOWN, ae.UNKNOWN)


def test_an_uncleanly_stopped_session_is_partial():
    ev = cpap.assemble_live(_facts(), counters=_counters(), stopped_cleanly=False)
    assert ev.completeness == ae.PARTIAL and ev.validation == ae.VALID


# ── the duration_check analog: the DEVICE's own verdict vs what streamed ───────
def test_device_declared_duration_disagreeing_makes_it_partial():
    """LastTherapyUseDateTime says the device ran 3600 s; only 1800 s streamed. The artifact is whole
    and valid, but it is half the therapy session — PARTIAL, with the disagreement first-class."""
    ev = cpap.assemble_live(
        _facts(), counters=_counters(), stopped_cleanly=True, device_declared_duration_s=3600, observed_duration_s=1800
    )
    assert ev.duration_check.delta_s == 1800, "sign convention: stored - observed"
    assert ev.duration_check.agrees is False
    assert (ev.validation, ev.completeness) == (ae.VALID, ae.PARTIAL)


def test_one_sided_duration_makes_no_comparison():
    ev = cpap.assemble_live(_facts(), counters=_counters(), observed_duration_s=1800)
    assert ev.duration_check.agrees is None and ev.duration_check.delta_s is None


def test_end_time_derives_only_from_an_observed_duration():
    ev = cpap.assemble_live(_facts(), counters=_counters(), start_time_ms=1000.0, observed_duration_s=60)
    assert ev.end_time_ms == 61000.0
    assert cpap.assemble_live(_facts(), start_time_ms=1000.0).end_time_ms is None


# ── artifact identity: the durable record, never the derived EDF (INV9) ────────
def test_the_artifact_is_the_raw_record_and_the_edf_is_provenance():
    ev = cpap.assemble_live(_facts(), counters=_counters(), edf_path="/tmp/night/x_BRP.edf")
    assert ev.artifact_path == "/tmp/cpap-raw-x.jsonl", "the authoritative copy is the artifact"
    assert ev.provenance["edf_artifact"] == "/tmp/night/x_BRP.edf"
    assert ev.source == ae.SOURCE_LIVE and ev.signal == cpap.SIGNAL_BRP


def test_full_counters_ride_in_provenance_unprojected():
    """transport/decode are a LOSSY view; the forensic record must survive intact (§8)."""
    c = _counters(foreign_stream=4, stalls=2)
    ev = cpap.assemble_live(_facts(), counters=c)
    assert ev.provenance["gap_counters"] == c


def test_a_foreign_frame_is_not_counted_as_loss():
    """A frame for another streamId was never ours — it is neither transport nor decode loss."""
    ev = cpap.assemble_live(_facts(), counters=_counters(foreign_stream=9), stopped_cleanly=True)
    assert ev.transport_gaps == 0 and ev.decode_gaps == 0 and ev.completeness == ae.COMPLETE


def test_no_hash_is_invented():
    assert cpap.assemble_live(_facts(), counters=_counters()).artifact_sha256 is None


# ── the STORED spool source — never merged with live (§10) ─────────────────────
def _row(status="NO_MORE_DATA", seq=1, sha="a" * 64, nbytes=100):
    return {
        "device": "AS11-01",
        "session": "s1",
        "spool_type": "brp",
        "committed_cursor": "2026-08-25T01:00:00",
        "round_seq": seq,
        "round": {"from": "2026-08-25T00:00:00", "bytes": nbytes, "sha256": sha, "status": status},
    }


def test_spool_is_a_distinct_source_from_live():
    ev = cpap.assemble_spool([_row()])
    assert ev.source == ae.SOURCE_STORED_SPOOL and ev.source != ae.SOURCE_LIVE


def test_spool_no_more_data_is_complete_and_promote_verified():
    ev = cpap.assemble_spool([_row(seq=1, nbytes=100), _row(seq=2, nbytes=50)])
    assert (ev.validation, ev.completeness) == (ae.VALID, ae.COMPLETE)
    assert ev.validation_depth == cpap.DEPTH_SPOOL_PROMOTE
    assert ev.artifact_size == 150 and ev.provenance["rounds"] == 2


def test_spool_more_data_pending_is_valid_but_partial():
    ev = cpap.assemble_spool([_row(status="MORE_DATA_PENDING")])
    assert (ev.validation, ev.completeness) == (ae.VALID, ae.PARTIAL)


def test_spool_unknown_status_is_unknown_completeness():
    ev = cpap.assemble_spool([_row(status="SOMETHING_ELSE")])
    assert ev.completeness == ae.UNKNOWN


def test_an_empty_spool_ledger_is_unknown_not_a_complete_valid_acquisition():
    """THE §5 control for the stored path: no rows is UNKNOWN, not an empty successful pull."""
    ev = cpap.assemble_spool([], committed_dir="/spool/committed")
    assert ev.validation == ae.UNKNOWN and ev.completeness == ae.UNKNOWN
    assert ev.validation != ae.VALID and ev.completeness != ae.COMPLETE
    assert ev.artifact_size is None, "no rows ⇒ unknown size, never 0 bytes"
    assert ev.provenance["rounds"] == 0


def test_spool_invents_no_combined_hash():
    """Each round has its own sha; a hash over the set would be the second hashing system §12 forbids."""
    ev = cpap.assemble_spool([_row(sha="a" * 64), _row(sha="b" * 64)])
    assert ev.artifact_sha256 is None
    assert ev.provenance["round_sha256"] == ["a" * 64, "b" * 64]


def test_spool_does_not_fabricate_sample_or_gap_accounting():
    """A byte transfer has no frames — every stream-shaped field must be None/UNKNOWN, never 0."""
    ev = cpap.assemble_spool([_row()])
    assert ev.sample_count is None and ev.expected_sample_count == ae.UNKNOWN
    assert ev.transport_gaps == ae.UNKNOWN and ev.decode_gaps == ae.UNKNOWN
    assert ev.start_time_ms is None and ev.end_time_ms is None, "cursors are the consumer's to localise"


def test_spool_identity_falls_back_to_the_ledger_then_honours_an_override():
    assert cpap.assemble_spool([_row()]).device_id == "AS11-01"
    assert cpap.assemble_spool([_row()], device_id="OVERRIDE").device_id == "OVERRIDE"


# ── cpap_record.acq_facts — the seam the envelope reads ────────────────────────
def test_acq_facts_reports_a_clean_close(tmp_path):
    p = tmp_path / "rec.jsonl"
    sink = cpap_record.RawRecordSink(
        str(p), device_id="AS11-01", session_id="s1", provenance={}, wall=lambda: "2026-08-25T00:00:00Z"
    )
    sink.open({}, 25.0)
    sink.on_batch({"stream_id": 1, "channels": {"PatientFlow": [1.0]}})
    sink.close()
    f = sink.acq_facts()
    assert f["closed"] is True and f["records"] == 1 and f["size"] > 0
    assert f["session_id"] == "s1" and f["device_id"] == "AS11-01" and f["path"] == str(p)


def test_acq_facts_on_a_never_opened_sink_is_not_closed(tmp_path):
    """_CLOSED is also the never-opened state. Without the explicit flag this reports a clean close for
    a record that was never written — which the envelope would read as VALID."""
    sink = cpap_record.RawRecordSink(str(tmp_path / "never.jsonl"), device_id="d", session_id="s", provenance={})
    f = sink.acq_facts()
    assert f["closed"] is False and f["records"] == 0
    assert f["size"] is None, "an absent file is unknown size, never 0"
    assert cpap.assemble_live(f).validation == ae.UNKNOWN


def test_acq_facts_mid_session_is_not_closed(tmp_path):
    p = tmp_path / "open.jsonl"
    sink = cpap_record.RawRecordSink(
        str(p), device_id="d", session_id="s", provenance={}, wall=lambda: "2026-08-25T00:00:00Z"
    )
    sink.open({}, 25.0)
    try:
        assert sink.acq_facts()["closed"] is False
    finally:
        sink.close()


# ── §18 EXECUTION WITNESS — the real pump, the real seam ───────────────────────
def _identity_factory(session_key):
    return (lambda p: p), (lambda w: w)


def _enc(obj):
    return (L.VCID_ENC_RX, json.dumps(obj).encode())


def _plain(obj):
    return (L.VCID_PLAIN_RX, json.dumps(obj).encode())


def _handshake():
    return [
        _plain({"id": 10, "result": {"challenge": (b"chal-16-bytes!!!").hex(), "nonce": NONCE.hex()}}),
        _plain({"id": 11, "result": {"confirmation": True}}),
    ]


def _ack():
    return _enc(
        {
            "id": 16,
            "result": {
                "dataIds": [{"dataId": "PatientFlow", "valid": True}, {"dataId": "MaskPressure", "valid": True}],
                "streamId": 1,
            },
        }
    )


def _data():
    return _enc(
        {
            "jsonrpc": "2.0",
            "method": "StreamData",
            "params": {
                "data": [{"PatientFlow": [0.1, 0.2]}, {"MaskPressure": [5.0, 5.1]}],
                "intervalMs": 40,
                "startTime": "2026-08-23T01:30:28.730Z",
                "streamId": 1,
            },
        }
    )


class _FakeDev:
    def __init__(self, frames):
        self._f = collections.deque(frames)

    async def write(self, frame):
        pass

    async def recv_frame(self):
        return self._f.popleft()


class _FakeBus:
    def register(self, *a, **k):
        pass

    def push(self, *a, **k):
        pass


class _FakeEdf:
    """Stands in for EdfSink: exposes `path`, has no `acq_facts` — the discriminator the pump uses."""

    path = "/tmp/night/x_BRP.edf"

    def open(self, channels, fs):
        pass

    def on_batch(self, batch):
        pass

    def close(self):
        pass


class _FakeRaw:
    def __init__(self):
        self.closed = False

    def open(self, channels, fs):
        pass

    def on_batch(self, batch):
        pass

    def close(self):
        self.closed = True

    def acq_facts(self):
        return _facts(closed=self.closed)


def test_the_production_pump_emits_the_envelope_after_the_sinks_close():
    """ARMED → TRIGGERED → SIDE EFFECT → ARTIFACT → ACQUISITION EVIDENCE, through the real pump."""
    got = []
    raw = _FakeRaw()
    dev = _FakeDev(_handshake() + [_ack(), _data(), _data()])
    n = asyncio.run(
        CS.stream_to_bus(
            _FakeBus(),
            dev.write,
            dev.recv_frame,
            PAIR_KEY,
            "cid",
            cipher_factory=_identity_factory,
            max_batches=2,
            extra_sinks=[raw, _FakeEdf()],
            acq_evidence_out=got.append,
        )
    )
    assert n == 2
    assert len(got) == 1, "exactly one envelope per session"
    ev = got[0]
    # it describes the REAL artifact, and was assembled AFTER the close (else validation is UNKNOWN)
    assert ev.validation == ae.VALID, "assembled after the sink closed"
    # ABSENCE-SURVEY aa1146c0a994: the PRODUCTION summary leaves stalls / post_drop_tail unmeasured (nothing
    # assigns them), so a clean, lossless session is UNKNOWN — the COMPLETE this asserted was never earned.
    # `overflow` joined that list on 2026-11-09: its only writer is a queue no production module
    # builds (residue 2026-11-08-cpap-transport-overflow-has-no-live-writer).
    assert ev.completeness == ae.UNKNOWN
    assert ev.provenance["unmeasured_loss"] == ["overflow", "stalls", "post_drop_tail"]
    assert ev.artifact_path == "/tmp/cpap-raw-x.jsonl"
    assert ev.provenance["edf_artifact"] == "/tmp/night/x_BRP.edf"
    assert ev.provenance["observed_interval_ms"] == 40, "the DEVICE's observed interval reached it"
    # 2 batches x (2 flow + 2 pressure): samples_ok counts SAMPLES across channels, not frames — the
    # number the pump actually accepted, not one this test assumed.
    assert ev.sample_count == 8
    assert ev.schema == ae.SCHEMA


def test_an_interrupted_session_still_emits_and_is_partial():
    """The control that makes the witness meaningful: a dropped link is exactly when the envelope
    matters, and it must NOT claim a clean stop."""
    got = []
    dev = _FakeDev(_handshake() + [_ack(), _data()])  # frames run out mid-stream → the link "drops"
    try:
        asyncio.run(
            CS.stream_to_bus(
                _FakeBus(),
                dev.write,
                dev.recv_frame,
                PAIR_KEY,
                "cid",
                cipher_factory=_identity_factory,
                extra_sinks=[_FakeRaw()],
                acq_evidence_out=got.append,
            )
        )
    except Exception:  # noqa: BLE001 — the drop is the point; the envelope is what we assert on
        pass
    assert len(got) == 1, "an interrupted night still gets its evidence"
    assert got[0].provenance["stopped_cleanly"] is False
    assert got[0].completeness == ae.PARTIAL


# ── `post_drop_tail` gained a writer (capture → cpap_stream → as11_pull), so the list CAN empty ────
def _data_at(start, *, interval_ms=40):
    """A StreamData frame on the DEVICE clock, so the continuity tracker can compare two of them —
    `_data()` above repeats one stamp, which reads as a mid-session break and counts a stall."""
    return _enc(
        {
            "jsonrpc": "2.0",
            "method": "StreamData",
            "params": {
                "data": [{"PatientFlow": [0.1, 0.2]}, {"MaskPressure": [5.0, 5.1]}],
                "intervalMs": interval_ms,
                "startTime": start,
                "streamId": 1,
            },
        }
    )


def test_the_production_pump_with_TWO_WRITERS_LIVE_still_stops_SHORT_of_COMPLETE():
    """Two of the three loss categories have writers — `stalls` from the continuity tracker (#3700)
    and `post_drop_tail` from the transport's drop probe. Each one empties its own slot, which is what
    those two wirings bought.

    🔴 THIS TEST CLAIMED THE CENSUS HAD ENDED, under a name that said the pump reaches COMPLETE.
    It does not. `overflow` is a third category, and its only writer is `BoundedIngestQueue`, which no
    production module builds. The old assertions read an empty list and COMPLETE because `overflow`
    defaulted to 0 and sat outside `lost_coverage` altogether — an unlooked-for category that looked
    measured (residue 2026-11-08-cpap-transport-overflow-has-no-live-writer). So the pump stops one
    category short of COMPLETE, and names the one."""
    import cpap_continuity

    tracker = cpap_continuity.ContinuityTracker()
    tracker.note_start()
    got = []
    # two frames, 2 samples x 40 ms apart on the device's own clock: contiguous, so `stalls` is a
    # measured 0 rather than None — the state COMPLETE exists to be reachable from.
    dev = _FakeDev(_handshake() + [_ack(), _data_at("2026-08-23T01:30:28.730Z"), _data_at("2026-08-23T01:30:28.810Z")])
    n = asyncio.run(
        CS.stream_to_bus(
            _FakeBus(),
            dev.write,
            dev.recv_frame,
            PAIR_KEY,
            "cid",
            cipher_factory=_identity_factory,
            max_batches=2,
            extra_sinks=[_FakeRaw()],
            acq_evidence_out=got.append,
            continuity=tracker,
            link_down=lambda: False,
        )
    )
    assert n == 2
    ev = got[0]
    assert ev.provenance["unmeasured_loss"] == ["overflow"], "the one category with no writer, named"
    assert ev.completeness == ae.UNKNOWN, "two of three looked for; COMPLETE needs all three"
    assert ev.transport_gaps == ae.UNKNOWN, "a sum over an unmeasured term is not a number"
    assert ev.provenance["gap_counters"]["post_drop_tail"] == 0, "the measured half still rides raw"


def test_a_COUNTED_TAIL_IS_NOT_LOSS_and_the_drop_is_what_makes_the_night_PARTIAL():
    """The line this unit draws. `stream_to_bus` DRAINS the tail on disconnect and every sink receives
    it, so a tail frame is delivered data and stays out of `total_lost` and out of the completeness sum.
    What makes such a night partial is the unsolicited stop itself, which the envelope already read."""
    got = []
    dev = _FakeDev(_handshake() + [_ack(), _data()])  # frames run out mid-stream → the link "drops"
    try:
        asyncio.run(
            CS.stream_to_bus(
                _FakeBus(),
                dev.write,
                dev.recv_frame,
                PAIR_KEY,
                "cid",
                cipher_factory=_identity_factory,
                extra_sinks=[_FakeRaw()],
                acq_evidence_out=got.append,
                link_down=lambda: True,
            )
        )
    except Exception:  # noqa: BLE001 — the drop is the point; the envelope is what we assert on
        pass
    ev = got[0]
    # ⚠️ THIS READ `ev.transport_gaps >= 1` UNTIL 2026-11-09. The tail is MEASURED, but it shares
    # `transport_gaps` with the unmeasured `overflow`, and `_counter` refuses to publish a partial sum
    # as a total. So the PROJECTION reads UNKNOWN while the measured count rides untruncated in
    # `provenance`, which the next line reads. No count is lost; one surface stopped overstating.
    assert ev.transport_gaps == ae.UNKNOWN, "one unmeasured term makes the SUM unmeasured"
    assert ev.provenance["gap_counters"]["post_drop_tail"] >= 1, "the tail was read and counted"
    assert ev.provenance["gap_counters"]["total_lost"] == 0, "a delivered tail frame is not lost"
    assert "post_drop_tail" not in ev.provenance["unmeasured_loss"]
    assert ev.completeness == ae.PARTIAL and ev.provenance["stopped_cleanly"] is False


def test_no_evidence_callback_leaves_the_pump_unchanged():
    dev = _FakeDev(_handshake() + [_ack(), _data()])
    n = asyncio.run(
        CS.stream_to_bus(
            _FakeBus(),
            dev.write,
            dev.recv_frame,
            PAIR_KEY,
            "cid",
            cipher_factory=_identity_factory,
            max_batches=1,
            extra_sinks=[_FakeRaw()],
        )
    )
    assert n == 1


def test_a_failing_evidence_writer_never_sinks_the_acquisition():
    """The report must not destroy the thing it reports on."""

    def _boom(_ev):
        raise RuntimeError("sidecar disk full")

    dev = _FakeDev(_handshake() + [_ack(), _data()])
    n = asyncio.run(
        CS.stream_to_bus(
            _FakeBus(),
            dev.write,
            dev.recv_frame,
            PAIR_KEY,
            "cid",
            cipher_factory=_identity_factory,
            max_batches=1,
            extra_sinks=[_FakeRaw()],
            acq_evidence_out=_boom,
        )
    )
    assert n == 1, "the pump still reports its delivered count"


def test_no_raw_record_means_no_envelope():
    """With only a derived EDF there is no authoritative artifact to describe — emitting one would be
    a fabricated acquisition fact."""
    got = []
    dev = _FakeDev(_handshake() + [_ack(), _data()])
    asyncio.run(
        CS.stream_to_bus(
            _FakeBus(),
            dev.write,
            dev.recv_frame,
            PAIR_KEY,
            "cid",
            cipher_factory=_identity_factory,
            max_batches=1,
            extra_sinks=[_FakeEdf()],
            acq_evidence_out=got.append,
        )
    )
    assert got == []


# ── §4 ACQUISITION ⟂ SCIENCE ───────────────────────────────────────────────────
def _values(obj):
    """Every scalar VALUE in a nested dict/list, as lowercase strings."""
    if isinstance(obj, dict):
        for v in obj.values():
            yield from _values(v)
    elif isinstance(obj, list):
        for v in obj:
            yield from _values(v)
    elif obj is not None:
        yield str(obj).lower()


def test_the_envelope_carries_no_scientific_evidence_tier():
    """Acquisition integrity must never leak into the science ladder (measured/validated/...).

    Scans VALUES, not the raw blob. A tier leaks in as a GRADE — i.e. as a value — whereas a KEY may
    legitimately contain a tier word: `clock_offset.measured_at_ms` is a timestamp saying when a clock
    comparison was taken, not a claim that anything is `measured`-tier. The blob-wide scan this
    replaced flagged exactly that, which is a false positive on the field name rather than a finding.
    The value scan is also the STRONGER check for the real hazard: `{"evidence": "measured"}` is caught
    either way, but only the value scan stays true as honest field names accumulate."""
    ev = cpap.assemble_live(_facts(), counters=_counters(), stopped_cleanly=True)
    vals = list(_values(ev.to_dict()))
    for tier in ("measured", "validated", "emerging", "experimental", "heuristic"):
        assert tier not in vals, f"acquisition evidence must not carry the {tier} science tier"


def test_the_tier_control_still_catches_a_real_leak():
    """Guard the guard — the value scan must still fire on a tier appearing as a GRADE. Without this,
    narrowing the scan above could have quietly disabled the control it was meant to preserve."""
    leaked = {"validation": "VALID", "provenance": {"evidence": "measured"}}
    vals = list(_values(leaked))
    assert "measured" in vals, "the control must catch a tier that leaks in as a value"


# ── the capture.py production wiring: the sidecar writer ───────────────────────
def test_the_sidecar_writer_lands_the_envelope_beside_the_raw_record(tmp_path):
    """The Phase B side effect: one `<raw-record>.meta.json` in the SAME shape and placement the
    O2Ring `.dat` path already uses, so one reader handles both devices."""
    import capture

    rec = tmp_path / "cpap-raw-s1.jsonl"
    rec.write_text("{}\n")
    ev = cpap.assemble_live(_facts(path=str(rec)), counters=_counters(), stopped_cleanly=True)
    capture._cpap_acq_evidence_writer()(ev)

    blob = json.loads((tmp_path / "cpap-raw-s1.jsonl.meta.json").read_text())
    assert blob["acquisition_evidence"]["schema"] == ae.SCHEMA
    assert blob["acquisition_evidence"]["source"] == ae.SOURCE_LIVE
    assert blob["acquisition_evidence"]["validation"] == ae.VALID


def test_the_sidecar_writer_writes_nothing_without_an_artifact_path(tmp_path):
    import capture

    capture._cpap_acq_evidence_writer()(cpap.assemble_live(_facts(path=None)))
    assert list(tmp_path.iterdir()) == []


def test_a_failing_sidecar_write_is_logged_not_raised(tmp_path):
    """The raw record is already durable; losing the REPORT must not look like losing the capture."""
    import capture

    # a path whose parent does not exist — the open() raises OSError inside the writer
    ev = cpap.assemble_live(_facts(path=str(tmp_path / "absent-dir" / "rec.jsonl")))
    capture._cpap_acq_evidence_writer()(ev)  # must not raise


def test_the_controller_is_armed_with_a_writer_only_when_a_raw_record_exists(tmp_path):
    """The ARMED half of the §18 witness. With no raw_record_dir there is no authoritative artifact,
    so there must be no writer — an envelope about nothing is a fabricated acquisition fact."""
    import capture

    armed = capture._build_cpap_controller(
        object(), {"cpap": {"ble_stream": {"raw_record_dir": str(tmp_path)}}}, str(tmp_path / "config.yaml")
    )
    assert armed._acq_evidence_out is not None

    unarmed = capture._build_cpap_controller(object(), {"cpap": {}}, str(tmp_path / "config.yaml"))
    assert unarmed._acq_evidence_out is None


def test_the_controller_forwards_the_writer_to_the_pump():
    """The link between ARMED and TRIGGERED: the controller must actually hand the writer to the pump.
    Without this, a controller that accepts `acq_evidence_out` and quietly drops it is invisible — the
    envelope would simply never be emitted in production while every assembler test stayed green."""
    seen = {}

    async def pump(
        bus, write, recv_frame, pk, cid, *, channels=None, should_stop=None, extra_sinks=None, acq_evidence_out=None
    ):
        seen["out"] = acq_evidence_out
        seen["called"] = True

    async def connect():
        async def write(_f):
            pass

        async def recv_frame():
            await asyncio.sleep(3600)

        async def disconnect():
            pass

        return write, recv_frame, disconnect

    def _writer(_ev):
        pass

    async def _drive(out):
        c = CS.LiveStreamController(
            types.SimpleNamespace(unregister=lambda _key: None),  # a stream that ends drops its cards
            connect,
            lambda: {"masterPairKey": "aa" * 32, "clientId": "cid"},
            dict,
            pump=pump,
            acq_evidence_out=out,
        )
        await c.op("start")
        await asyncio.sleep(0.01)

    asyncio.run(_drive(_writer))
    assert seen["out"] is _writer, "the controller must forward the writer it was given"

    seen.clear()
    asyncio.run(_drive(None))
    assert seen.get("out") is None, "and must not invent one when none was configured"


# ── v1.1.0 · the measured clock offset (CPAPDEX-STR-SUMMARY-INGEST's clock box) ──
def test_absent_clock_offset_is_the_honest_absence_record_not_a_zero():
    """THE control for this field. An unmeasured offset must not read as "the clocks agreed" — that is
    a measurement nobody made, and a consumer would apply 0 s of correction believing it was checked."""
    ev = cpap.assemble_live(_facts())
    assert ev.clock_offset.offset_sec is None
    assert ev.clock_offset.offset_sec != 0 and ev.clock_offset.offset_sec != 0.0
    assert ev.clock_offset.measured is False
    assert ev.clock_offset.reference == ae.UNKNOWN and ev.clock_offset.method == ae.UNKNOWN


def test_a_measured_ZERO_offset_is_measured():
    """The mirror control, and the reason `measured` exists instead of truthiness: 0.0 s is a REAL
    result (the device agreed with the reference) and is falsy. `if offset_sec:` would discard it."""
    z = ae.ClockOffset(0.0, 1.0, "host-stratum1", "GetDateTime")
    assert z.measured is True
    assert bool(z.offset_sec) is False, "0.0 is falsy — which is exactly why callers must gate on .measured"


@pytest.mark.parametrize(
    "offset, at_ms, reference",
    [
        (None, 1.0, "host-wall"),
        (math.nan, 1.0, "host-wall"),
        (math.inf, 1.0, "host-wall"),
        (True, 1.0, "host-wall"),
        ("3.0", 1.0, "host-wall"),
        (3.0, None, "host-wall"),
        (3.0, math.nan, "host-wall"),
        (3.0, 1.0, ae.UNKNOWN),
        (3.0, 1.0, ""),
        (3.0, 1.0, None),
    ],
)
def test_an_offset_with_no_number_no_time_or_no_reference_is_NOT_measured(offset, at_ms, reference):
    """`device_start_from_host` moves the start of a file by this offset, so it must refuse each of these."""
    off = ae.ClockOffset(offset, at_ms, reference, "GetDateTime")
    assert off.measured is False
    with pytest.raises(ValueError, match="the clock offset is UNKNOWN"):
        cpap_edf.device_start_from_host((2026, 12, 25, 1, 2, 3), off)


def test_an_integer_offset_and_an_integer_time_are_measured():
    assert ae.ClockOffset(-3, 1755000000000, "host-wall", "GetDateTime").measured is True


def test_a_supplied_offset_rides_the_envelope_with_its_provenance():
    """An offset without WHEN and AGAINST-WHAT is a bare number nobody can responsibly apply — a device
    crystal drifts, so last week's offset is not tonight's. The provenance is a field, not a comment."""
    off = ae.ClockOffset(-2520.0, 1755000000000.0, "host-stratum1", "GetDateTime")
    ev = cpap.assemble_live(_facts(), clock_offset=off)
    assert ev.clock_offset.offset_sec == -2520.0
    assert ev.clock_offset.measured_at_ms == 1755000000000.0
    assert ev.clock_offset.reference == "host-stratum1"
    assert ev.clock_offset.method == "GetDateTime"
    # and it survives serialisation, since the sidecar is what a Dex will read
    assert json.loads(json.dumps(ev.to_dict()))["clock_offset"]["offset_sec"] == -2520.0


def test_the_sign_convention_is_pinned():
    """POSITIVE = the DEVICE reads LATER than the reference. Unpinned, a consumer has a 50 % chance of
    correcting in the wrong direction — and a doubled error looks like a plausible offset."""
    ev = cpap.assemble_live(_facts(), clock_offset=ae.ClockOffset(-2520.0, 1.0, "host-stratum1", "GetDateTime"))
    assert ev.clock_offset.offset_sec < 0, "the AS11 runs BEHIND the host, so its offset is negative"


def test_the_spool_path_carries_the_offset_too():
    ev = cpap.assemble_spool([_row()], clock_offset=ae.ClockOffset(-2520.0, 1.0, "host-stratum1", "GetDateTime"))
    assert ev.clock_offset.offset_sec == -2520.0
    assert cpap.assemble_spool([]).clock_offset.measured is False, "an empty ledger measures no clock"


def test_the_field_is_additive_and_the_schema_version_moved():
    """A new FIELD moves the version (unlike SOURCE_STORED_SPOOL, which added a VALUE to an open
    vocabulary). And every pre-existing caller keeps working without passing it."""
    assert ae.SCHEMA_VERSION == "1.1.0"
    ev = cpap.assemble_live(_facts(), counters=_counters(), stopped_cleanly=True)
    assert ev.validation == ae.VALID and ev.completeness == ae.COMPLETE, "unchanged by the addition"
    assert "clock_offset" in ev.to_dict()


# ── PASS-THROUGH IDENTITY — every field the assembler forwards, pinned ─────────
def test_assemble_live_forwards_every_field_it_is_given():
    """Diff-scoped mutation showed the assembler could return `None` for session_id, device_id,
    artifact_size, artifact_sha256, clock_status, start_time_ms and provenance.records with the suite
    still green: the Phase B tests asserted the DERIVED axes (validation/completeness/gaps) thoroughly
    and never checked that the CARRIED values arrive. A field silently blanked here is an envelope that
    describes the wrong acquisition, which is worse than one that refuses."""
    off = ae.ClockOffset(-2520.0, 1.0, "host-stratum1", "GetDateTime")
    ev = cpap.assemble_live(
        _facts(),
        counters=_counters(),
        clock_status="device+host",
        start_time_ms=1000.0,
        observed_duration_s=60,
        artifact_sha256="deadbeef",
        clock_offset=off,
        edf_path="/e.edf",
        observed_interval_ms=40,
        device_state="Therapy",
        stopped_cleanly=True,
    )
    assert ev.session_id == "20260825T013000Z-abc123"
    assert ev.device_id == "AS11-01"
    assert ev.artifact_path == "/tmp/cpap-raw-x.jsonl"
    assert ev.artifact_size == 8192
    assert ev.artifact_sha256 == "deadbeef"
    assert ev.clock_status == "device+host"
    assert ev.start_time_ms == 1000.0
    assert ev.device_state == "Therapy"
    assert ev.provenance["records"] == 42
    assert ev.provenance["edf_artifact"] == "/e.edf"
    assert ev.provenance["observed_interval_ms"] == 40
    assert ev.provenance["stopped_cleanly"] is True
    assert ev.clock_offset.offset_sec == -2520.0


def test_the_gap_categories_read_the_RIGHT_counters():
    """`_counter(counters, "overflow", "post_drop_tail")` mutated to drop or None-ify a key survived —
    nothing pinned WHICH counters feed which category. Distinct values per key make a swap visible."""
    c = _counters(overflow=3, post_drop_tail=5, malformed=7, foreign_stream=11)
    ev = cpap.assemble_live(_facts(), counters=c)
    assert ev.transport_gaps == 8, "transport = overflow(3) + post_drop_tail(5), and NOTHING else"
    assert ev.decode_gaps == 7, "decode = malformed(7) alone"
    # the foreign frames (11) appear in NEITHER — they were never ours
    assert ev.transport_gaps != 19 and ev.decode_gaps != 18


def test_sink_errors_ADD_to_total_lost_they_do_not_subtract():
    """`lost = total_lost + sink_errors` mutated to `-` survived. With equal values the subtraction
    yields 0 and the night reads COMPLETE — a durable-record loss erased by an arithmetic flip."""
    ev = cpap.assemble_live(_facts(), counters=_counters(total_lost=3, sink_errors=3), stopped_cleanly=True)
    assert ev.completeness == ae.PARTIAL, "3 lost + 3 sink errors is loss; 3 - 3 = 0 would read COMPLETE"


def test_complete_requires_BOTH_a_clean_stop_AND_accounting():
    """`stopped_cleanly is True and counters` mutated to `or` survived: with `or`, a clean stop and NO
    accounting reports COMPLETE — asserting completeness from a stream nobody counted."""
    ev = cpap.assemble_live(_facts(), counters=None, stopped_cleanly=True)
    assert ev.completeness == ae.UNKNOWN, "a clean stop without counters is UNKNOWN, never COMPLETE"


def test_validation_depth_is_named_on_the_explicit_verdict_path():
    """`validation_depth = DEPTH_JSONL_CLOSED` mutated to None survived on the artifact_valid branch —
    a verdict with no stated depth is a bare boolean, which is what `validation_depth` exists to prevent."""
    ev = cpap.assemble_live(_facts(), counters=_counters(), artifact_valid=True)
    assert ev.validation == ae.VALID and ev.validation_depth == cpap.DEPTH_JSONL_CLOSED


def test_assemble_spool_forwards_its_ledger_fields():
    """The spool mirror of the pass-through gap: signal, artifact_path, committed_cursor and
    round_seq_last could all blank out with the suite green."""
    ev = cpap.assemble_spool([_row(seq=7)], committed_dir="/spool/committed")
    assert ev.signal == "brp", "the spool_type IS the signal name"
    assert ev.artifact_path == "/spool/committed"
    assert ev.provenance["committed_cursor"] == "2026-08-25T01:00:00"
    assert ev.provenance["round_seq_last"] == 7
    assert ev.provenance["status"] == "NO_MORE_DATA"
    assert ev.session_id == "s1" and ev.device_id == "AS11-01"


def test_the_empty_ledger_record_is_pinned_FIELD_BY_FIELD():
    """The empty-ledger branch returns a whole literal record, and mutation showed most of its fields
    could change with the suite green — the earlier test asserted only validation/completeness/rounds.
    An honest-absence record is exactly the thing that must be pinned field by field: every one of these
    is a claim of "we do not know", and any of them flipping to a value would fabricate knowledge."""
    ev = cpap.assemble_spool([], device_id="AS11-01", session_id="s9", committed_dir="/spool/committed")
    assert ev.source == ae.SOURCE_STORED_SPOOL
    assert ev.session_id == "s9" and ev.device_id == "AS11-01", "the caller's identity is still carried"
    assert ev.signal is None
    assert ev.start_time_ms is None and ev.end_time_ms is None
    assert ev.sample_count is None and ev.expected_sample_count == ae.UNKNOWN
    assert ev.transport_gaps == ae.UNKNOWN and ev.decode_gaps == ae.UNKNOWN
    assert ev.artifact_path == "/spool/committed"
    assert ev.artifact_size is None and ev.artifact_sha256 is None
    assert ev.validation == ae.UNKNOWN and ev.validation_depth is None
    assert ev.completeness == ae.UNKNOWN
    assert ev.device_state == ae.UNKNOWN
    assert ev.clock_offset.measured is False
    assert ev.duration_check.agrees is None and ev.duration_check.source == ae.UNKNOWN
    assert ev.provenance == {"rounds": 0, "committed_cursor": None}


def test_device_state_is_carried_on_BOTH_paths_and_defaults_to_unknown():
    """`device_state if device_state is not None else UNKNOWN` survived four mutations — nothing pinned
    that a SUPPLIED state is carried on the spool path, nor that an empty string is carried rather than
    swallowed by a truthiness test."""
    assert cpap.assemble_spool([_row()], device_state="Therapy").device_state == "Therapy"
    assert cpap.assemble_spool([], device_state="Standby").device_state == "Standby"
    assert cpap.assemble_live(_facts(), device_state="Standby").device_state == "Standby"
    # None ⇒ UNKNOWN, but "" is a supplied value and must NOT become UNKNOWN (an `or` would swallow it)
    assert cpap.assemble_live(_facts(), device_state="").device_state == ""
    assert cpap.assemble_spool([_row()], device_state="").device_state == ""


def test_the_spool_duration_check_is_the_unknown_record():
    """A spool pull compares no durations; the record must be the honest-absence one, not a fabricated
    agreement."""
    dc = cpap.assemble_spool([_row()]).duration_check
    assert dc.stored_s is None and dc.observed_s is None
    assert dc.delta_s is None and dc.agrees is None and dc.source == ae.UNKNOWN


def test_spool_artifact_size_sums_every_round_not_just_the_last():
    """`total_bytes = sum(...)` — a mutation that returns only one round's bytes would still look
    plausible on a single-round ledger, so this uses THREE distinct sizes."""
    ev = cpap.assemble_spool([_row(nbytes=100), _row(nbytes=20), _row(nbytes=3)])
    assert ev.artifact_size == 123, "100 + 20 + 3 — distinct so any single-round answer is visible"


def test_lost_starts_at_zero_so_no_counters_means_no_fabricated_loss():
    """`lost = 0` mutated to None survived. With None the completeness branch would raise or misread;
    with counters absent the honest answer is UNKNOWN, reached without inventing a loss count."""
    ev = cpap.assemble_live(_facts(), counters=None, stopped_cleanly=False)
    assert ev.completeness == ae.PARTIAL, "an unclean stop is PARTIAL even with no accounting at all"


def test_clock_facts_are_carried_on_BOTH_spool_paths():
    """`clock_status` and `clock_offset` are carried on the populated AND the empty-ledger branch —
    mutation showed each could blank out independently, and the empty branch is the one a reader is
    most likely to forget, because "no rounds" feels like "nothing to say"."""
    off = ae.ClockOffset(-2520.0, 1.0, "host-stratum1", "GetDateTime")
    populated = cpap.assemble_spool([_row()], clock_status="device+host", clock_offset=off)
    assert populated.clock_status == "device+host" and populated.clock_offset.offset_sec == -2520.0
    empty = cpap.assemble_spool([], clock_status="host", clock_offset=off)
    assert empty.clock_status == "host", "an empty ledger still knows which clocks were involved"
    assert empty.clock_offset.offset_sec == -2520.0, "and still carries a measured offset"


def test_a_round_with_no_byte_count_contributes_ZERO_not_one():
    """`(… or 0)` mutated to `(… or 1)` survived: with every round well-formed the fallback never
    fires, so the suite never saw it. A malformed round must add nothing to the artifact size —
    inventing a byte per unreadable round is a small fabrication that scales with the ledger."""
    rows = [_row(nbytes=100), {"device": "d", "session": "s", "spool_type": "brp", "round": {}}]
    assert cpap.assemble_spool(rows).artifact_size == 100, "the byte-less round adds 0, not 1"


# ── one ledger, many spool types (board #19366, N1 and N4) ─────────────────────
def _typed(
    spool_type, status="NO_MORE_DATA", seq=1, nbytes=100, cursor="2026-08-25T00:00:00", nxt="2026-08-25T01:00:00"
):
    return {
        "device": "AS11-01",
        "session": "s1",
        "spool_type": spool_type,
        "committed_cursor": nxt,
        "round_seq": seq,
        "round": {"from": cursor, "bytes": nbytes, "sha256": "c" * 64, "status": status},
    }


def test_a_pending_type_makes_the_ledger_partial_when_another_type_wrote_the_last_line():
    """Type A still has data on the device. Type B is complete and wrote the last line. The last line
    read COMPLETE for the two of them, with type B as the signal."""
    ev = cpap.assemble_spool([_typed("A", "MORE_DATA_PENDING", seq=1), _typed("B", seq=2, nbytes=50)])
    assert ev.completeness == ae.PARTIAL
    assert ev.signal is None, "two types have no one signal name"
    assert ev.artifact_size == 150


def test_a_pending_type_decides_in_each_order_of_the_rows():
    ev = cpap.assemble_spool([_typed("B", seq=1), _typed("A", "MORE_DATA_PENDING", seq=2)])
    assert ev.completeness == ae.PARTIAL


def test_two_complete_types_are_complete_and_each_type_is_named():
    ev = cpap.assemble_spool(
        [_typed("A", seq=3, nxt="2026-08-25T02:00:00"), _typed("B", seq=4, nxt="2026-08-25T03:00:00")]
    )
    assert ev.completeness == ae.COMPLETE and ev.signal is None
    assert ev.provenance["by_type"] == [
        {"spool_type": "A", "status": "NO_MORE_DATA", "committed_cursor": "2026-08-25T02:00:00", "round_seq_last": 3},
        {"spool_type": "B", "status": "NO_MORE_DATA", "committed_cursor": "2026-08-25T03:00:00", "round_seq_last": 4},
    ]


def test_the_last_row_of_a_type_is_its_verdict_not_an_earlier_one():
    """Type A was pending and then finished. Type B wrote a line between the two."""
    rows = [_typed("A", "MORE_DATA_PENDING", seq=1), _typed("B", seq=2), _typed("A", seq=3)]
    ev = cpap.assemble_spool(rows)
    assert ev.completeness == ae.COMPLETE
    assert [t["round_seq_last"] for t in ev.provenance["by_type"]] == [3, 2]


def test_a_status_that_nobody_can_read_is_unknown_beside_a_complete_type():
    ev = cpap.assemble_spool([_typed("A", "SOMETHING_ELSE", seq=1), _typed("B", seq=2)])
    assert ev.completeness == ae.UNKNOWN


def test_a_pending_type_is_partial_beside_a_status_that_nobody_can_read():
    """PARTIAL is a measured fact of type A, and the unread status of type B cannot take it back."""
    ev = cpap.assemble_spool([_typed("A", "MORE_DATA_PENDING", seq=1), _typed("B", "SOMETHING_ELSE", seq=2)])
    assert ev.completeness == ae.PARTIAL


def test_a_row_with_no_type_belongs_to_each_type():
    """The same rule as `cpap_spool.last_committed_cursor`. The untyped pending row is the last row of
    type A and of type B, and it is no third type."""
    rows = [_typed("A", seq=1), _typed("B", seq=2), _typed(None, "MORE_DATA_PENDING", seq=3)]
    ev = cpap.assemble_spool(rows)
    assert ev.completeness == ae.PARTIAL
    assert [(t["spool_type"], t["round_seq_last"]) for t in ev.provenance["by_type"]] == [("A", 3), ("B", 3)]


def test_a_ledger_of_untyped_rows_only_is_one_group_with_no_signal():
    ev = cpap.assemble_spool([_typed(None, "MORE_DATA_PENDING", seq=1), _typed(None, seq=2)])
    assert ev.completeness == ae.COMPLETE and ev.signal is None
    assert ev.provenance["by_type"] == [
        {"spool_type": None, "status": "NO_MORE_DATA", "committed_cursor": "2026-08-25T01:00:00", "round_seq_last": 2}
    ]


def test_one_type_with_an_untyped_row_keeps_its_signal():
    ev = cpap.assemble_spool([_typed(None, seq=1), _typed("A", seq=2)])
    assert ev.signal == "A"
    ev = cpap.assemble_spool([_typed("A", seq=1), _typed(None, seq=2)])
    assert ev.signal == "A", "the untyped last row names no signal, and type A is still the one type"


def test_a_longer_body_at_one_cursor_counts_once_beside_the_store_size():
    """The device serves a longer body at a cursor that it served before. The store holds the two
    rounds, and the data span is the last one."""
    rows = [
        _typed("A", seq=1, nbytes=100),
        _typed("A", seq=2, nbytes=160),
        _typed("B", seq=3, nbytes=40),
        _typed("A", seq=4, nbytes=7, cursor="2026-08-26T00:00:00"),
    ]
    ev = cpap.assemble_spool(rows)
    assert ev.artifact_size == 307, "the store: 100 + 160 + 40 + 7"
    assert ev.provenance["bytes_last_round_per_cursor"] == 207, "160 + 40 + 7"


def test_one_cursor_of_two_types_is_two_spans():
    rows = [_typed("A", seq=1, nbytes=100), _typed("B", seq=2, nbytes=40)]
    assert cpap.assemble_spool(rows).provenance["bytes_last_round_per_cursor"] == 140


def test_a_round_with_no_byte_count_adds_zero_to_the_span_count():
    rows = [
        _typed("A", seq=1, nbytes=100),
        {"spool_type": "A", "round": {"from": "2026-08-27T00:00:00"}},
        {"spool_type": "B"},
    ]
    ev = cpap.assemble_spool(rows)
    assert ev.provenance["bytes_last_round_per_cursor"] == 100


# ── the acquisition START — what makes an envelope JOINABLE to a night ────────
def test_the_envelope_carries_the_acquisition_start_so_it_can_be_joined():
    """WHY THIS FIELD MATTERS: a CPAP night is built from SD EDFs, whose filenames carry no host
    session id — so a Dex cannot join an envelope to a night the way OxyDex does (by filename). The
    join has to be by DAY, which needs a time. Before this, every production CPAP envelope had
    `start_time_ms: null` and was joinable to nothing at all."""
    raw = _facts(first_device_start="2026-08-23T01:30:28.730Z")
    ms = __import__("cpap_edf_writer").device_stamp_to_tms(raw["first_device_start"])
    ev = cpap.assemble_live(raw, counters=_counters(), start_time_ms=ms)
    assert ev.start_time_ms == ms and ev.start_time_ms is not None


def test_an_undatable_stamp_leaves_the_start_ABSENT_never_now():
    """§2.6 — a stamp that cannot be parsed is null, never today's date. A fabricated start would join
    the envelope to the WRONG night, which is worse than joining to none."""
    import cpap_edf_writer as w

    assert w.device_stamp_to_tms("nonsense") is None
    assert w.device_stamp_to_tms(None) is None
    assert w.device_stamp_to_tms("") is None
    assert cpap.assemble_live(_facts(), start_time_ms=None).start_time_ms is None


def test_a_calendar_invalid_stamp_is_refused_not_rolled():
    """Clock Contract §2.7 — Date arithmetic silently ROLLS Feb 30 onto March. The parser must refuse."""
    import cpap_edf_writer as w

    assert w.device_stamp_to_tms("2026-02-30T00:00:00Z") is None
    assert w.device_stamp_to_tms("2026-13-01T00:00:00Z") is None
    assert w.device_stamp_to_tms("2026-08-23T25:00:00Z") is None


def test_a_zoned_stamp_resolves_to_local_civil_not_utc_verbatim():
    """The device's live stamp is UTC ('…Z') but its own SD recording and OSCAR use local civil, so
    writing the UTC components verbatim mis-dates by the UTC offset.

    ⚠️ THIS ASSERTS THE CONVERSION, NOT A DIFFERENCE. An earlier version asserted `zoned != floating`
    and was ENVIRONMENT-DEPENDENT: it passed on the author's machine (EDT, offset −4 h) and FAILED on
    the UTC runner, where local civil and UTC legitimately COINCIDE and the two forms are equal. The
    honest invariant is that the zoned stamp resolves to the box's local-civil rendering of that
    instant — which is a difference of exactly the local offset, and correctly ZERO under TZ=UTC."""
    import calendar
    import time

    import cpap_edf_writer as w

    zoned = w.device_stamp_to_tms("2026-08-23T01:30:28.730Z")
    floating = w.device_stamp_to_tms("2026-08-23 01:30:28")
    assert zoned is not None and floating is not None
    # the instant '…Z' denotes, then that instant rendered in the box's local civil time
    utc_epoch = calendar.timegm((2026, 8, 23, 1, 30, 28, 0, 0, 0))
    lt = time.localtime(utc_epoch)
    expect = calendar.timegm((lt.tm_year, lt.tm_mon, lt.tm_mday, lt.tm_hour, lt.tm_min, lt.tm_sec, 0, 0, 0)) * 1000.0
    assert zoned == expect, "a zoned stamp resolves to the LOCAL CIVIL rendering of its instant"
    # and the gap between the two forms IS the local UTC offset — zero under UTC, non-zero elsewhere
    assert zoned - floating == -(time.altzone if lt.tm_isdst else time.timezone) * 1000.0


def test_the_raw_sink_captures_the_FIRST_batch_stamp_and_keeps_it(tmp_path):
    """The FIRST batch is the acquisition's start; later batches must not overwrite it, or the envelope
    would report the last stamp seen and drift later as the night ran."""
    p = tmp_path / "rec.jsonl"
    sink = cpap_record.RawRecordSink(
        str(p), device_id="d", session_id="s", provenance={}, wall=lambda: "2026-08-25T00:00:00Z"
    )
    sink.open({}, 25.0)
    try:
        assert sink.acq_facts()["first_device_start"] is None, "nothing streamed yet ⇒ absent, not a date"
        sink.on_batch({"stream_id": 1, "start_time": "2026-08-23T01:30:28.730Z", "channels": {}})
        sink.on_batch({"stream_id": 1, "start_time": "2026-08-23T05:59:59.000Z", "channels": {}})
    finally:
        sink.close()
    assert sink.acq_facts()["first_device_start"] == "2026-08-23T01:30:28.730Z", "FIRST, not last"


def test_the_pump_actually_passes_the_start_through(monkeypatch):
    """The wiring witness. `_emit_acq_evidence` converting the stamp but not FORWARDING it would leave
    every envelope unjoinable while every assembler test stayed green — the same unpinned-wiring shape
    as the controller hand-off (#1784)."""
    got = []

    class _RawWithStamp(_FakeRaw):
        def acq_facts(self):
            f = _facts(closed=self.closed)
            f["first_device_start"] = "2026-08-23T01:30:28.730Z"
            return f

    dev = _FakeDev(_handshake() + [_ack(), _data()])
    asyncio.run(
        CS.stream_to_bus(
            _FakeBus(),
            dev.write,
            dev.recv_frame,
            PAIR_KEY,
            "cid",
            cipher_factory=_identity_factory,
            max_batches=1,
            extra_sinks=[_RawWithStamp()],
            acq_evidence_out=got.append,
        )
    )
    assert len(got) == 1
    import cpap_edf_writer as w

    assert got[0].start_time_ms == w.device_stamp_to_tms("2026-08-23T01:30:28.730Z")
    assert got[0].start_time_ms is not None, "the envelope must leave the pump JOINABLE"


def test_the_start_conversion_yields_an_ABSOLUTE_ms_value():
    """Every other test here compares two outputs of the SAME function, so a uniform scaling error
    (`* 1000` → `/ 1000`, or `* 1001`) passes them all — the relationship survives while the value is
    wrong. Only an absolute known-answer catches that, so this pins one stamp to its exact epoch ms."""
    import calendar

    import cpap_edf_writer as w

    # a stamp with no zone is already floating local civil, so its tMs is timegm of the components
    expect = calendar.timegm((2026, 8, 23, 1, 30, 28, 0, 0, 0)) * 1000.0
    got = w.device_stamp_to_tms("2026-08-23 01:30:28")
    assert got == expect
    assert got == 1787448628000.0, "an exact epoch-ms known answer — not a relationship between outputs"
    assert got > 1e12, "milliseconds, not seconds — a /1000 slip lands near 1.79e9 and still 'looks like' a time"


def test_the_record_header_carries_the_provenance_it_was_given(tmp_path):
    """`self._provenance = provenance` mutated to None survived — nothing read the header back."""
    p = tmp_path / "rec.jsonl"
    sink = cpap_record.RawRecordSink(
        str(p),
        device_id="AS11-01",
        session_id="s1",
        provenance={"unit": "cpap_stream", "wiring": "P1+P3"},
        wall=lambda: "2026-08-25T00:00:00Z",
    )
    sink.open({}, 25.0)
    sink.close()
    header = json.loads(p.read_text().splitlines()[0])
    assert header["provenance"] == {"unit": "cpap_stream", "wiring": "P1+P3"}
    assert header["session_id"] == "s1" and header["device_id"] == "AS11-01"


class _RawAndPath(_FakeRaw):
    """A sink with BOTH `path` and `acq_facts` — the discriminating shape for the EDF picker, which
    must select the sink that is NOT the raw record. With `and` → `or` this one would be mistaken for
    the EDF and its path reported as the derived artifact."""

    path = "/tmp/not-the-edf"


def test_the_edf_picker_excludes_the_raw_record_even_when_it_exposes_a_path():
    got = []
    dev = _FakeDev(_handshake() + [_ack(), _data()])
    asyncio.run(
        CS.stream_to_bus(
            _FakeBus(),
            dev.write,
            dev.recv_frame,
            PAIR_KEY,
            "cid",
            cipher_factory=_identity_factory,
            max_batches=1,
            extra_sinks=[_RawAndPath(), _FakeEdf()],
            acq_evidence_out=got.append,
        )
    )
    assert len(got) == 1
    assert got[0].provenance["edf_artifact"] == "/tmp/night/x_BRP.edf", "the RAW record is never the EDF"


def test_no_raw_sink_returns_CLEANLY_rather_than_raising_into_the_handler(caplog):
    """`next(…, None)` mutated to drop the default survived: with no raw sink it raises StopIteration,
    the blanket handler swallows it, and the observable result — no envelope — is identical. The
    difference is that one path is a clean early return and the other is a caught crash that logs an
    exception every session. Asserting the LOG distinguishes them; asserting the envelope cannot."""
    got = []
    dev = _FakeDev(_handshake() + [_ack(), _data()])
    with caplog.at_level(logging.ERROR, logger="tepna.cpap"):
        asyncio.run(
            CS.stream_to_bus(
                _FakeBus(),
                dev.write,
                dev.recv_frame,
                PAIR_KEY,
                "cid",
                cipher_factory=_identity_factory,
                max_batches=1,
                extra_sinks=[_FakeEdf()],
                acq_evidence_out=got.append,
            )
        )
    assert got == [], "no raw record ⇒ no envelope"
    assert not [r for r in caplog.records if "acquisition-evidence emit failed" in r.message], (
        "a missing raw sink is an expected shape, not a failure to log — it must return, not raise"
    )


def test_an_UNMEASURED_gap_category_makes_its_aggregate_UNKNOWN_not_zero():
    """🔴 THE DEFECT THIS CLOSES. `transport_gaps` is `overflow + post_drop_tail`, and NOTHING increments
    `post_drop_tail` — measured 2026-09-18, no writer anywhere. `_counter` summed it with `or 0`, so the
    acquisition evidence surface published a forensic category as `0`, which by this module's own words
    means "counted, and none happened". A reader concluded no transport loss occurred; the truth is that
    transport loss was never looked for.

    That is §∅ at the evidence layer — an absence wearing the shape of a measurement, and worse than a
    missing field because a missing field is visible and a zero is not.

    One unmeasured term makes the SUM unmeasured: a partial total published as a total is the same lie
    in smaller print.
    """
    ev = cpap.assemble_live(_facts(), counters=_counters(post_drop_tail=None))
    assert ev.transport_gaps == ae.UNKNOWN, "an unmeasured term must not be summed as zero"
    assert ev.transport_gaps != 0
    # decode_gaps does NOT depend on the unmeasured term, so it stays a real measurement — the absence
    # must propagate exactly as far as it reaches and no further.
    assert ev.decode_gaps == 0


def test_a_measured_category_beside_an_unmeasured_one_still_reports():
    """The bound on the rule above. A term that IS measured must not be erased by an absent one
    anywhere the two are not summed together — otherwise the fix would trade one blind spot for a wider
    one. (`overflow` is the absent one on the production pump, not the live one this line once named:
    residue 2026-11-08-cpap-transport-overflow-has-no-live-writer.)"""
    ev = cpap.assemble_live(_facts(), counters=_counters(malformed=7, post_drop_tail=None))
    assert ev.decode_gaps == 7 and ev.transport_gaps == ae.UNKNOWN


# ── INV8 · continuity_status — wired by the BUILDER, not behind a config key ──────────────────────
def test_the_builder_ALWAYS_wires_a_continuity_tracker_regardless_of_config(tmp_path):
    """🔴 The half-wired trap, pinned. `raw_record_dir` is a config key and is OFF on the production box,
    so INV9's centrepiece is not in effect there. INV8 must not join it: the tracker is constructed by
    the builder unconditionally — an empty config, no root, no raw record — so a real recovery on any box
    lands a verdict. A tracker only tests could construct would be `AcqLifecycle` all over again."""
    import capture
    import cpap_continuity

    for cfg in (
        {"cpap": {}},
        {"cpap": {"ble_stream": {}}},
        {"cpap": {"ble_stream": {"raw_record_dir": str(tmp_path)}}},
    ):
        ctl = capture._build_cpap_controller(object(), cfg, str(tmp_path / "config.yaml"))
        assert isinstance(ctl._continuity, cpap_continuity.ContinuityTracker), cfg
        assert ctl.continuity_resume_hint is False, "no root ⇒ no record ⇒ no hint (no claim)"


def test_the_builder_reads_the_resume_hint_from_the_real_autostart_record(tmp_path):
    """∅ A daemon restarted mid-therapy must open its first session `resumed-unverified`. The only
    cross-restart memory is the auto-start record; the builder reads it ONCE and hands the hint to the
    controller, which consumes it on the first start. Both halves asserted: an open session ⇒ hint,
    a closed/absent one ⇒ no hint."""
    import json
    import capture

    root = tmp_path / "root"
    (root / "captures").mkdir(parents=True)
    cfgp = str(tmp_path / "config.yaml")

    (root / "captures" / "cpap-autostart-session.json").write_text(json.dumps({"session_ms": 1789719792589.3}))
    ctl = capture._build_cpap_controller(object(), {"root": str(root), "cpap": {}}, cfgp)
    assert ctl.continuity_resume_hint is True

    (root / "captures" / "cpap-autostart-session.json").write_text(
        json.dumps({"session_ms": None, "manual_stop": False})
    )
    ctl2 = capture._build_cpap_controller(object(), {"root": str(root), "cpap": {}}, cfgp)
    assert ctl2.continuity_resume_hint is False

    (root / "captures" / "cpap-autostart-session.json").unlink()
    ctl3 = capture._build_cpap_controller(object(), {"root": str(root), "cpap": {}}, cfgp)
    assert ctl3.continuity_resume_hint is False, "no record ⇒ no claim"


def test_the_envelope_carries_None_not_a_default_when_no_tracker_was_wired():
    """∅ `assemble_live` with no `continuity=` must record absence, never `continuous`."""
    import acq_evidence_cpap

    env = acq_evidence_cpap.assemble_live({"session_id": "s", "device_id": "d"}, counters=None)
    assert env.provenance["continuity"] is None


# ── ABSENCE-SURVEY aa1146c0a994: COMPLETE is a claim about EVERY loss category ───────────────────────
def test_TODAYS_live_summary_shape_is_UNKNOWN_with_the_unmeasured_categories_named():
    """The real cpap_ingest summary: overflow / stalls / post_drop_tail have no writer, so they are None
    and listed in lost_coverage_missing. A cleanly stopped session with zero counted loss used to read
    COMPLETE here.

    ⚠️ THIS NAMED TWO CATEGORIES UNTIL 2026-11-09, and it is a HAND-BUILT dict, so it stayed green
    while the real record disagreed with it. The two tests at the end of this file drive the real
    record instead (residue 2026-11-08-cpap-transport-overflow-has-no-live-writer)."""
    c = _counters(
        overflow=None,
        stalls=None,
        post_drop_tail=None,
        lost_coverage_missing=["overflow", "stalls", "post_drop_tail"],
    )
    ev = cpap.assemble_live(_facts(), counters=c, stopped_cleanly=True)
    assert ev.completeness == ae.UNKNOWN
    assert ev.provenance["unmeasured_loss"] == ["overflow", "stalls", "post_drop_tail"]


def test_a_summary_WITHOUT_a_total_or_a_coverage_list_is_not_complete():
    for drop in ("total_lost", "lost_coverage_missing"):
        c = {k: v for k, v in _counters().items() if k != drop}
        ev = cpap.assemble_live(_facts(), counters=c, stopped_cleanly=True)
        assert ev.completeness == ae.UNKNOWN and ev.provenance["unmeasured_loss"] == [drop], drop


def test_KNOWN_loss_still_reads_partial_even_with_categories_unmeasured():
    c = _counters(overflow=7, total_lost=7, lost_coverage_missing=["stalls"])
    ev = cpap.assemble_live(_facts(), counters=c, stopped_cleanly=True)
    assert ev.completeness == ae.PARTIAL and ev.provenance["unmeasured_loss"] == ["stalls"]


def test_complete_is_reachable_once_every_category_is_measured():
    ev = cpap.assemble_live(_facts(), counters=_counters(), stopped_cleanly=True)
    assert ev.completeness == ae.COMPLETE and ev.provenance["unmeasured_loss"] == []


def test_an_UNMEASURED_sink_errors_cannot_be_stamped_COMPLETE():
    """🔴 THE MUTANT THIS KILLS, and the survey row it reopens. `assemble_live` summed
    `int(counters.get("sink_errors") or 0)` — the same `or 0` `_counter` was fixed to refuse at the top of
    this file, where the contract is stated: 0 means "counted, and none happened".

    ⚠️ AND `sink_errors` WAS MISSING FROM `unmeasured_loss`, which is what made it stampable. The survey
    row this block cites (`aa1146c0a994`, kind `aggregate-over-absence`) is marked **fixed**, and its
    remedy names `total_lost` and `lost_coverage_missing` only. So with `total_lost` present at 0,
    `lost_coverage_missing` present and EMPTY, a clean stop, and `sink_errors` None, the list came out
    empty and the acquisition read COMPLETE — a claim about EVERY loss category, earned without measuring
    one. `sink_errors` is INV9 loss (the batch reached the bus, not the durable record), deliberately
    outside `GapCounters.total_lost`, so it is the category least likely to have a writer.

    Muse's coverage note is the reason this was invisible: `:748` covers `sink_errors` ADDING and `:850`
    records the `or 0` mutant surviving on well-formed rounds — the None case was uncovered in both."""
    c = _counters(sink_errors=None)
    ev = cpap.assemble_live(_facts(), counters=c, stopped_cleanly=True)
    assert ev.completeness == ae.UNKNOWN, f"an unmeasured loss category cannot be COMPLETE, got {ev.completeness}"
    assert ev.provenance["unmeasured_loss"] == ["sink_errors"], ev.provenance["unmeasured_loss"]


def test_a_MEASURED_loss_still_reads_PARTIAL_while_sink_errors_is_unmeasured():
    """The asymmetry is deliberate, and it is the reason `lost` sums the measured categories rather than
    collapsing to UNKNOWN: a known loss is a FINDING and must not be downgraded by its neighbour's
    absence. PARTIAL with the unmeasured category named says strictly more than UNKNOWN would."""
    c = _counters(total_lost=7, overflow=7, sink_errors=None)
    ev = cpap.assemble_live(_facts(), counters=c, stopped_cleanly=True)
    assert ev.completeness == ae.PARTIAL, ev.completeness
    assert ev.provenance["unmeasured_loss"] == ["sink_errors"], ev.provenance["unmeasured_loss"]


def test_the_round_record_ALWAYS_CARRIES_bytes_which_is_why_or_0_is_safe_here():
    """The premise behind the one `or 0` in this module that is NOT a defect (the `total_bytes` sum).

    Asked with the `sink_errors` fix: is an absent `bytes` unmeasured, or a real zero? A real zero —
    `cpap_spool.make_row` sets it unconditionally from `len(data)`, so there is no "nobody counted" state
    for it to be confused with. An EMPTY payload is the case that settles it: it yields `bytes == 0`, a
    counted zero, which is exactly what `_counter`'s contract means by 0.

    ⚠️ THIS WAS FIRST WRITTEN AS A SOURCE SCAN (`inspect.getsource`, asserting one writer) and
    `test_mutation_hygiene::test_no_test_reads_a_mutatable_module_source_raw` REFUSED it — correctly: a
    test that reads a mutatable module's source reads the MUTATED source under the gate, so it measures
    text rather than behaviour. The behavioural form is also the stronger one, because it pins what the
    reader actually depends on: every row carries the key, and the value tracks the payload."""
    import cpap_spool

    for payload in (b"", b"\x00", b"abc" * 100):
        row = cpap_spool.make_row(
            device="dev",
            session="sess",
            spool_type="brp",
            cursor_in="0",
            committed_cursor="0",
            round_seq=1,
            data=payload,
            status="NO_MORE_DATA",
            filename="f.jsonl",
        )
        rnd = row["round"]
        assert "bytes" in rnd, f"a round record must always carry `bytes`, else the sum fabricates: {rnd}"
        assert rnd["bytes"] == len(payload), (len(payload), rnd["bytes"])
    # the empty payload is the whole point: 0 here is COUNTED, not absent
    assert (
        cpap_spool.make_row(
            device="d",
            session="s",
            spool_type="brp",
            cursor_in="0",
            committed_cursor="0",
            round_seq=1,
            data=b"",
            status="NO_MORE_DATA",
            filename="f.jsonl",
        )["round"]["bytes"]
        == 0
    )


# ── `stalls` gained a writer (cpap_continuity → cpap_stream), so the completeness axis must read it ──


def test_a_MEASURED_stall_is_known_loss_and_makes_the_acquisition_PARTIAL():
    """🔴 The trap this closes. GapCounters keeps `stalls` out of `total_lost` on purpose — it counts
    stall events on the device clock, not frames — so the completeness axis has to sum it here. Without
    that, the field that just gained a detector would stamp COMPLETE over a detected loss, which is the
    `sink_errors` defect recorded in this module, reappearing one field over."""
    c = _counters(stalls=3, lost_coverage_missing=[])
    ev = cpap.assemble_live(_facts(), counters=c, stopped_cleanly=True)
    assert ev.completeness == ae.PARTIAL, "a detected stall is loss, however clean the stop"
    assert ev.provenance["unmeasured_loss"] == [], "it was measured — the complaint is the value, not the absence"


def test_an_UNMEASURED_stall_contributes_no_loss_and_is_NAMED_instead():
    """The asymmetry this module states: an absent category adds nothing to the sum (§∅ — never a
    fabricated zero) and goes into `unmeasured_loss`, which is what keeps it out of COMPLETE."""
    c = _counters(stalls=None, lost_coverage_missing=["stalls"])
    ev = cpap.assemble_live(_facts(), counters=c, stopped_cleanly=True)
    assert ev.completeness == ae.UNKNOWN, "not PARTIAL: nothing was found, only unlooked-for"
    assert ev.provenance["unmeasured_loss"] == ["stalls"]


def test_a_measured_ZERO_stall_does_not_block_COMPLETE():
    """The bound. 0 means "compared, and the device clock was contiguous" — the state COMPLETE exists
    to be reachable from."""
    ev = cpap.assemble_live(_facts(), counters=_counters(stalls=0), stopped_cleanly=True)
    assert ev.completeness == ae.COMPLETE


# ── `clock_status` gained a producer on this rail (cpap_stream → clock_status_for) ─────────────────
def test_a_record_that_holds_BOTH_stamps_names_BOTH_clocks():
    """`on_batch` writes `device_start` verbatim beside `host_wall`, so a record whose first batch
    carried a device stamp holds two clocks and the word says so."""
    assert cpap.clock_status_for(_facts(first_device_start="2026-08-23T01:30:28.730Z")) == ae.CLOCK_DEVICE_AND_HOST


def test_a_record_the_device_never_stamped_names_the_HOST_alone():
    """`_first_device_start` stays None only when NO batch carried a `start_time` — the device never
    stamped anything, so there is no second clock to compare against."""
    assert cpap.clock_status_for(_facts()) == ae.CLOCK_HOST_ONLY


def test_an_EMPTY_record_is_reached_by_NEITHER_clock_so_the_word_is_none():
    """🔴 The trap. `acq_evidence` says a live stream always has a host, which reads as "a live rail is
    never `none`" — and on this rail that is wrong, because the HOST stamp is written per BATCH. With
    zero batches the file holds its header line alone, which carries no stamp of either kind, so `host`
    would claim a stamp no byte of the artifact holds."""
    assert cpap.clock_status_for(_facts(records=0)) == ae.CLOCK_NONE


def test_an_ABSENT_batch_count_is_UNKNOWN_never_none():
    """∅ A facts dict that does not state its batch count cannot tell "nothing streamed" from "not
    measured". `none` is a conclusion; this is missing information."""
    assert cpap.clock_status_for(_facts(records=None)) == ae.UNKNOWN
    assert cpap.clock_status_for(None) == ae.UNKNOWN, "no facts at all is the same absence"


def test_the_pump_NAMES_the_clocks_instead_of_defaulting_to_UNKNOWN():
    """The wiring witness, and it runs the pump TWICE on purpose. `_emit_acq_evidence` left this field
    unpassed, so `assemble_live`'s `UNKNOWN` default stood on every live CPAP envelope the box has
    written — in the same call that hands the envelope a MEASURED offset between the two clocks it
    would not name. A single-case assertion would also pass a wiring that hardcoded one word, so the
    two runs must DIFFER: the word has to travel from the record, not from the call site."""
    words = []
    for stamp in ("2026-08-23T01:30:28.730Z", None):

        class _RawWithStamp(_FakeRaw):
            def acq_facts(self, _s=stamp):
                f = _facts(closed=self.closed)
                f["first_device_start"] = _s
                return f

        got = []
        dev = _FakeDev(_handshake() + [_ack(), _data()])
        asyncio.run(
            CS.stream_to_bus(
                _FakeBus(),
                dev.write,
                dev.recv_frame,
                PAIR_KEY,
                "cid",
                cipher_factory=_identity_factory,
                max_batches=1,
                extra_sinks=[_RawWithStamp()],
                acq_evidence_out=got.append,
            )
        )
        assert len(got) == 1
        words.append(got[0].clock_status)
    assert words == [ae.CLOCK_DEVICE_AND_HOST, ae.CLOCK_HOST_ONLY]
    assert ae.UNKNOWN not in words, "the default is what this wiring exists to replace"


# ── THE PRODUCTION PUMP'S OWN RECORD, NOT A HAND-BUILT DICT ───────────────────────────────────────
# Residue 2026-11-08-cpap-transport-overflow-has-no-live-writer. Every test above feeds `_counters()`,
# a dict this file writes, and that dict has carried `"overflow": 0` since it was written. So the
# surface could publish `transport_gaps` as a measurement for two months while the real pump had no
# writer for half the category, and no test here disagreed.
#
# 🔴 A HELPER DICT CANNOT FALSIFY A CLAIM ABOUT THE REAL RECORD. These two build the counters with
# `cpap_ingest.GapCounters` instead, which is the object the pump actually hands this assembler.


def test_the_REAL_live_record_publishes_transport_gaps_as_UNKNOWN_not_as_a_number():
    """🔴 THE DEFECT THIS ROW CLOSES, measured through the real record. `transport_gaps` is
    `overflow + post_drop_tail`. The drop probe gives `post_drop_tail` a writer, so the sum used to
    publish a NUMBER under a comment saying both halves were measured. Nothing measured `overflow`.

    One unmeasured term makes the sum unmeasured, and the number it replaces was not smaller — it was
    a claim that a queue had been watched."""
    import cpap_ingest

    c = cpap_ingest.GapCounters(frames_ok=100, samples_ok=5000, malformed=2, stalls=0)
    c.note_link_down_frame(False)
    assert c.post_drop_tail == 0 and c.overflow is None, "the pump's real shape: one half looked, one did not"

    ev = cpap.assemble_live(_facts(), counters=c.summary(), stopped_cleanly=True)
    assert ev.transport_gaps == ae.UNKNOWN, "a measured tail plus an unmeasured overflow is not a measurement"
    assert ev.transport_gaps != 0
    assert ev.decode_gaps == 2, "decode loss was measured and still reports — the absence spreads no further"
    assert "overflow" in ev.provenance["unmeasured_loss"], "and the envelope names the category nobody watched"


def test_the_REAL_live_record_cannot_reach_COMPLETE_while_a_loss_category_is_unwatched():
    """∅ COMPLETE IS A CLAIM ABOUT EVERY LOSS CATEGORY, and this is the behaviour change the row costs.

    A clean stop with every other category measured used to stamp COMPLETE on the production pump,
    because `lost_coverage` omitted `overflow` and `unmeasured_loss` therefore came out empty. The
    claim was earned without watching one of the three transport categories. It now reads UNKNOWN and
    names the reason, which is the honest word until a queue counts or the category is retired."""
    import cpap_ingest

    c = cpap_ingest.GapCounters(frames_ok=100, samples_ok=5000, stalls=0)
    c.note_link_down_frame(False)
    ev = cpap.assemble_live(_facts(), counters=c.summary(), stopped_cleanly=True)
    assert ev.completeness == ae.UNKNOWN
    assert ev.provenance["unmeasured_loss"] == ["overflow"], "exactly one category, named"

    # The bound: wiring a queue is what earns COMPLETE back, and nothing else here moves.
    cpap_ingest.BoundedIngestQueue(capacity=8, counters=c)
    ev2 = cpap.assemble_live(_facts(), counters=c.summary(), stopped_cleanly=True)
    assert ev2.completeness == ae.COMPLETE and ev2.provenance["unmeasured_loss"] == []
    assert ev2.transport_gaps == 0, "every half counted, and none happened — which is what 0 may say"


def test_an_ABSENT_stalls_count_is_named_even_when_the_coverage_list_is_empty():
    """API sweep, 2026-12-13 — acq_evidence_cpap.py, the `unmeasured_loss` block. `stalls` joins the
    loss sum because GapCounters keeps it out of `total_lost`, so an absent `stalls` must be named the
    way an absent `sink_errors` is. With the coverage list empty, nothing else names it, and a clean
    stop over 0/0 used to stamp COMPLETE without anything measuring stalls."""
    for c in (_counters(stalls=None), {k: v for k, v in _counters().items() if k != "stalls"}):
        ev = cpap.assemble_live(_facts(), counters=c, stopped_cleanly=True)
        assert ev.completeness == ae.UNKNOWN, "an unmeasured stall count is absence, not a measured zero"
        assert ev.provenance["unmeasured_loss"] == ["stalls"], ev.provenance["unmeasured_loss"]


def test_an_ABSENT_stalls_count_already_named_by_the_coverage_list_is_named_once():
    """The bound for the check above: when `lost_coverage_missing` already names `stalls`, the list
    carries it once, not twice."""
    c = _counters(stalls=None, lost_coverage_missing=["overflow", "stalls"])
    ev = cpap.assemble_live(_facts(), counters=c, stopped_cleanly=True)
    assert ev.provenance["unmeasured_loss"] == ["overflow", "stalls"]


def test_the_spool_assembler_keeps_a_given_session_and_names_each_absent_input():
    """Three survivors of the CI mutation run on 08aca050c. A given session id wins over the id of the
    last row. An absent clock offset is the unknown offset, and an absent device state is UNKNOWN:
    neither is None."""
    assert cpap.assemble_spool([_row()], session_id="given-session").session_id == "given-session"
    ev = cpap.assemble_spool([_row()])
    assert ev.clock_offset == cpap.ae.ClockOffset.unknown() and ev.clock_offset is not None
    assert ev.device_state == cpap.ae.UNKNOWN
    off = cpap.ae.ClockOffset(1.5, 2.0, "host", "GetDateTime")
    ev = cpap.assemble_spool([_row()], clock_offset=off, device_state="IDLE")
    assert ev.clock_offset is off and ev.device_state == "IDLE"
