# tepna-capture — tests/test_radioclock.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# The radio-clock collector's pure core. Every test here is one of two questions:
#
#   * Does a packet that is NOT what we are looking for get rejected, rather than decoded into a
#     plausible number? Most of this file is that question, because the failure mode of a binary
#     parser is not a crash — it is a well-formed value read from the wrong offset.
#   * Does an unmeasured quantity come back ABSENT? An anchor that cannot be attributed must be None
#     and render blank; the one thing this module must never do is pick between two candidates it
#     cannot tell apart.
#
# ⚠️ THE ANCHOR REPORT'S BYTES ARE CONSTRUCTED FROM A HEADER, NOT CAPTURED FROM THE AIR. The layout
# is `sdc_hci_vs.h`'s `SDC_HCI_SUBEVENT_VS_CONN_ANCHOR_POINT_UPDATE_REPORT` (subevent 0x82; u16
# conn_handle, u16 event_counter, u64 anchor_point_us; little-endian, packed) — the dongle was
# unflashed when this was written and no real report existed. This is a known-answer test against a
# SPECIFICATION, which is weaker than `test_polar_pmd.py`'s known-answer against a real frame.
# Replace `_anchor_event`'s bytes with the first real report the flashed dongle produces.

import os
import re
import struct

import localstamp
import polar_pmd as pmd
import pytest
import radioclock as rc
from _srcscan import after_last, module_source, until_anchor

_MAIN = rc.main
_MAIN_SLEEPS = 64  # far above any test's real retries; a loop that passes it never ends


@pytest.fixture(autouse=True)
def _a_probe_loop_that_never_ends_fails_fast(monkeypatch):
    """`main` probes a down adapter again with no end, so a mutant of its loop never leaves it.

    Under the real `time.sleep`, or an unbounded `waits.append`, that mutant hangs the test, and the
    mutation gate reads a time-out as UNDECIDED and refuses (#8795, mutants 49 and 54). Each call
    here goes through one bounded sleep: it records into the sleep the test gave, never sleeps for
    real, and fails the test at the bound.
    """

    def bounded(argv, *args, sleep=None, **kwargs):
        calls = []

        def nap(seconds):
            calls.append(seconds)
            if len(calls) > _MAIN_SLEEPS:
                raise AssertionError(f"main slept {len(calls)} times: the probe loop does not end")
            if sleep is not None:
                sleep(seconds)

        return _MAIN(argv, *args, sleep=nap, **kwargs)

    monkeypatch.setattr(rc, "main", bounded)


H10 = "AA:BB:CC:DD:E0:60"
VERITY = "AA:BB:CC:DD:E0:7E"


def _addr_bytes(text):
    """Colon form → the six little-endian bytes an HCI event carries."""
    return bytes(int(b, 16) for b in reversed(text.split(":")))


def _le_conn_complete(handle, address, subevent=rc.LE_CONNECTION_COMPLETE, status=0x00):
    params = bytes([subevent, status]) + struct.pack("<H", handle) + b"\x00"
    params += b"\x00" + _addr_bytes(address) + b"\x18\x00\x00\x00\x2a\x00\x00"
    return bytes([rc.HCI_EVT_LE_META, len(params)]) + params


def _disconnect(handle):
    params = b"\x00" + struct.pack("<H", handle) + b"\x13"
    return bytes([rc.HCI_EVT_DISCONNECT_COMPLETE, len(params)]) + params


def _anchor_event(handle, counter, anchor_us, subevent=rc.VS_SUBEVENT_CONN_ANCHOR_POINT_UPDATE):
    """One anchor report. Parameter length is 0x0D = 13: subevent 1 + handle 2 + counter 2 + us 8,
    so the whole event is 15 bytes on the wire."""
    params = bytes([subevent]) + struct.pack("<HHQ", handle, counter, anchor_us)
    return bytes([rc.HCI_EVT_VENDOR, len(params)]) + params


def _pmd_acl(handle, meas, last_ns, n_samples=3, pb=0x02):
    """An ACL packet carrying a PMD notification, framed the way the controller delivers it."""
    frame = bytes([meas]) + struct.pack("<Q", last_ns) + b"\x00" + b"\x01\x02\x03" * n_samples
    att = bytes([rc.ATT_HANDLE_VALUE_NOTIFICATION]) + struct.pack("<H", 0x0025) + frame
    l2cap = struct.pack("<HH", len(att), rc.L2CAP_CID_ATT) + att
    return struct.pack("<HH", (pb << 12) | handle, len(l2cap)) + l2cap


def _parse_acl_pmd(payload):
    """The two halves of a PMD frame read in one call: the structural ATT parse, then the PMD header.

    The collector performs these as SEPARATE steps, because the step between them decides whether the
    device speaks PMD at all, and the step after it counts a frame it cannot read. So the composition
    has no production caller and lives here — a module function its tests alone keep alive is the
    orphan `tools/find_unwired.py` names, and it reds `check.sh`.
    """
    got = rc.parse_acl_att_notification(payload)
    if got is None:
        return None
    handle, value = got
    fields = rc.pmd_fields(value)
    if fields is None:
        return None
    meas, last_sensor_ns = fields
    return handle, meas, last_sensor_ns


# ─── the anchor report ────────────────────────────────────────────────────────────────────────────


def test_the_anchor_report_parses_at_the_layout_the_header_specifies():
    ev = _anchor_event(0x0021, 4242, 0x0000_00A1_B2C3_D4E5)
    assert ev[1] == 0x0D and len(ev) == 15, "13 parameter bytes, 15 on the wire"
    got = rc.parse_hci_event(ev)
    assert got == {"kind": "anchor", "handle": 0x21, "event_counter": 4242, "anchor_us": 0x0000_00A1_B2C3_D4E5}


def test_a_vendor_event_that_is_not_the_anchor_subevent_is_not_an_anchor():
    """Vendor space is crowded and every other subevent has a different layout. Matching on the event
    code alone would decode an unrelated Nordic event into a confident microsecond value."""
    assert rc.parse_hci_event(_anchor_event(1, 2, 3, subevent=0x81)) is None
    assert rc.parse_anchor_report(b"") is None


def test_a_TRUNCATED_anchor_report_is_rejected_rather_than_read_short():
    """The socket hands us whatever arrived. A short buffer must not be unpacked from — that reads
    the next packet's bytes as this one's anchor, which is a large, precise, wrong number."""
    full = _anchor_event(0x0021, 7, 123456789)
    for cut in range(2, len(full)):
        assert rc.parse_hci_event(full[:cut]) is None, cut


def test_trailing_bytes_are_tolerated_so_a_later_firmware_field_does_not_break_the_parser():
    """Read by offset, not by exact length: an appended field is a compatible change, and pinning the
    length would make today's build the contract."""
    ev = _anchor_event(0x0021, 7, 999)
    grown = bytes([ev[0], ev[1] + 4]) + ev[2:] + b"\xde\xad\xbe\xef"
    assert rc.parse_hci_event(grown)["anchor_us"] == 999


def test_a_frame_whose_declared_length_exceeds_its_body_is_mis_framed_and_refused():
    ev = _anchor_event(0x0021, 7, 999)
    lying = bytes([ev[0], 0x40]) + ev[2:]
    assert rc.parse_hci_event(lying) is None


# ─── the handle ↔ address map ─────────────────────────────────────────────────────────────────────


def test_both_connection_complete_shapes_are_read_because_some_controllers_send_only_the_enhanced():
    for subevent in (rc.LE_CONNECTION_COMPLETE, rc.LE_ENHANCED_CONNECTION_COMPLETE):
        got = rc.parse_hci_event(_le_conn_complete(0x0040, H10, subevent=subevent))
        assert got == {"kind": "connect", "handle": 0x40, "address": H10}, subevent


def test_a_FAILED_connection_is_not_a_connection():
    """A failed attempt carries a handle field exactly like a successful one. Recording its address
    would put a peer on disk we never exchanged a byte with."""
    assert rc.parse_hci_event(_le_conn_complete(0x0040, H10, status=0x3E)) is None


def test_a_handle_is_dropped_on_disconnect_because_the_controller_REUSES_them():
    """The bug this prevents: handle 0x40 is the H10 tonight and the Verity twenty minutes later.
    Holding a stale entry writes one device's packets under the other's address."""
    m = rc.HandleMap()
    m.apply(rc.parse_hci_event(_le_conn_complete(0x0040, H10)))
    assert m.address(0x40) == H10 and len(m) == 1
    m.apply(rc.parse_hci_event(_disconnect(0x0040)))
    assert m.address(0x40) is None and len(m) == 0
    m.apply(rc.parse_hci_event(_le_conn_complete(0x0040, VERITY)))
    assert m.address(0x40) == VERITY


def test_an_unknown_handle_is_None_and_not_the_most_recent_device():
    """The collector may start mid-connection, so an unseen handle is a real state. None means the
    row is dropped; any fallback here invents an attribution."""
    m = rc.HandleMap()
    m.apply(rc.parse_hci_event(_le_conn_complete(0x0040, H10)))
    assert m.address(0x41) is None
    m.apply(None)  # a stream event we did not recognise changes nothing
    m.apply({"kind": "anchor"})
    assert len(m) == 1


def test_an_unrelated_event_code_is_ignored_rather_than_misread():
    assert rc.parse_hci_event(b"\x0e\x04\x01\x03\x0c\x00") is None  # Command Complete
    assert rc.parse_hci_event(b"") is None
    assert rc.parse_hci_event(bytes([rc.HCI_EVT_LE_META, 0x01, 0x02])) is None  # LE Adv Report
    assert rc.parse_hci_event(bytes([rc.HCI_EVT_LE_META, 0x00])) is None
    assert rc.parse_hci_event(bytes([rc.HCI_EVT_DISCONNECT_COMPLETE, 0x01, 0x00])) is None
    short = _le_conn_complete(0x0040, H10)[:6]
    assert rc.parse_hci_event(bytes([short[0], 0x02]) + short[2:4]) is None


# ─── the join key ─────────────────────────────────────────────────────────────────────────────────


def test_the_join_key_is_the_LAST_sample_stamp_read_raw_from_the_packet():
    """🔴 The defect this collector was nearly built on. Bytes 1..9 are the LAST sample's ns — the
    `last_sensor_ns` column — and `first_sensor_ns` is a back-timed value that is not in the packet.
    Joining on the wrong one matches zero rows on every multi-sample frame, and an empty join looks
    exactly like a night with no correlated packets."""
    ns = 819_000_000_000_000
    got = _parse_acl_pmd(_pmd_acl(0x0040, 0x00, ns))
    assert got == (0x40, 0x00, ns)


def test_the_measurement_type_is_masked_because_bit_7_is_a_recording_flag():
    """`polar_pmd.py` masks with 0x3F for this reason; an unmasked compare fails to match a type the
    moment the offline-recording bit is set."""
    assert _parse_acl_pmd(_pmd_acl(0x0040, 0x80, 5))[1] == 0x00
    assert _parse_acl_pmd(_pmd_acl(0x0040, 0x82, 5))[1] == 0x02


def test_a_CONTINUATION_fragment_is_refused_because_it_carries_no_L2CAP_header():
    """A continuation's first bytes are payload. Treating one as a start reads a PMD header out of
    ECG samples and yields a plausible ns value — the precise shape of a silent wrong answer."""
    assert _parse_acl_pmd(_pmd_acl(0x0040, 0x00, 5, pb=0x01)) is None


def test_anything_that_is_not_an_ATT_notification_on_the_ATT_channel_is_refused():
    ns = 700_000_000_000
    good = _pmd_acl(0x0040, 0x00, ns)
    assert _parse_acl_pmd(good) is not None
    signalling = bytearray(good)
    signalling[6] = 0x05  # L2CAP CID → signalling channel
    assert _parse_acl_pmd(bytes(signalling)) is None
    write_req = bytearray(good)
    write_req[8] = 0x12  # ATT opcode → Write Request
    assert _parse_acl_pmd(bytes(write_req)) is None


def test_a_short_or_lying_ACL_packet_is_refused_at_every_length():
    full = _pmd_acl(0x0040, 0x00, 42)
    for cut in range(0, len(full)):
        assert _parse_acl_pmd(full[:cut]) is None, cut
    lying_l2cap = bytearray(full)
    lying_l2cap[4] = 0xF0
    assert _parse_acl_pmd(bytes(lying_l2cap)) is None
    tiny = struct.pack("<HH", 0x0040, 4) + struct.pack("<HH", 0, rc.L2CAP_CID_ATT)
    assert _parse_acl_pmd(tiny) is None
    hdr_only = struct.pack("<HH", 0x0040, 3) + b"\x1b\x25\x00"
    assert _parse_acl_pmd(hdr_only) is None


def test_a_WELL_FORMED_notification_too_short_to_be_a_PMD_frame_is_refused():
    """Not every notification on the link is PMD data. A battery level is one byte and the PMD
    CONTROL POINT answers on its own handle with a short reply — both arrive as perfectly valid ATT
    notifications. Unpacking eight bytes of `last_sensor_ns` out of one would read past the value into
    whatever the parser was handed, so the length is checked against the FRAME's shape, not the
    packet's."""
    for value in (b"\x63", b"\xf0\x01\x00\x00", b"\x00" + struct.pack("<Q", 5)):
        att = bytes([rc.ATT_HANDLE_VALUE_NOTIFICATION]) + struct.pack("<H", 0x0029) + value
        l2cap = struct.pack("<HH", len(att), rc.L2CAP_CID_ATT) + att
        packet = struct.pack("<HH", (0x02 << 12) | 0x0040, len(l2cap)) + l2cap
        assert _parse_acl_pmd(packet) is None, value.hex()


# ─── the offset and the association ───────────────────────────────────────────────────────────────


def test_the_offset_is_a_median_and_is_UNAVAILABLE_below_three_samples():
    """Under three points there is no offset — §🔒 §7's ≥3 rule applied to the association. The
    consequence is a blank anchor, never a zero one."""
    t = rc.OffsetTracker()
    assert t.offset is None and t.jitter is None and not t.ready and t.n == 0
    t.add(1_000_100.0, 1_000_000)
    t.add(2_000_120.0, 2_000_000)
    assert t.offset is None, "two points define a line through any jitter and cannot be checked"
    t.add(3_000_110.0, 3_000_000)
    assert t.ready and t.offset == 110.0


def test_the_median_ignores_a_single_wild_delivery_and_a_mean_would_not():
    """One 470 ms stall is the observed BLE delivery jitter. It must not move the offset — which is
    the whole reason this is a median and not a fit."""
    t = rc.OffsetTracker()
    for i in range(9):
        t.add(1_000_000 + i * 1000 + 100.0, 1_000_000 + i * 1000)
    t.add(1_009_000 + 470_000.0, 1_009_000)
    assert t.offset == 100.0
    assert sum(t._samples) / t.n > 40_000, "the mean IS dragged; this is what we avoided"


def test_the_window_holds_only_the_last_N_samples():
    t = rc.OffsetTracker(window=4)
    for offset in (10, 10, 10, 10, 90, 90, 90, 90):
        t.add(1000 + offset, 1000)
    assert t.n == 4 and t.offset == 90.0


def test_jitter_is_the_MEASURED_spread_of_the_window_not_a_constant():
    """And it is ROBUST, which is the point and also its most surprising behaviour: a MAD does not
    move for a minority of excursions. Two wild samples in seven leave it at zero, because the window
    still says the offset is steady. That is the honest reading — with a steady offset, two anchors
    separated by any non-zero interval ARE distinguishable — and it is why no floor is added here: a
    floor would be the tuned constant this estimator exists to avoid."""
    t = rc.OffsetTracker()
    for d in (100.0, 100.0, 100.0, 100.0, 100.0):
        t.add(1000 + d, 1000)
    assert t.jitter == 0.0, "a perfectly steady link has no ambiguity radius"
    for d in (60.0, 140.0):
        t.add(1000 + d, 1000)
    assert t.jitter == 0.0, "two excursions in seven do not move a MAD — that is what robust means"
    for d in (55.0, 145.0, 40.0):
        t.add(1000 + d, 1000)
    assert t.jitter > 0.0, "once the spread reaches the middle of the window it IS the measurement"


def test_an_ACL_packet_is_attributed_to_the_event_it_FOLLOWS():
    anchors = [(10, 1_000_000), (11, 1_050_000), (12, 1_100_000)]
    assert rc.associate(1_060_000 + 200.0, anchors, 200.0, 5.0) == (11, 1_050_000)
    assert rc.associate(1_100_000 + 200.0, anchors, 200.0, 5.0) == (12, 1_100_000)


def test_a_packet_BEFORE_every_anchor_is_unattributed_rather_than_assigned_the_first():
    anchors = [(10, 1_000_000), (11, 1_050_000)]
    assert rc.associate(900_000 + 200.0, anchors, 200.0, 5.0) == (None, None)


def test_TWO_indistinguishable_anchors_yield_a_BLANK_and_never_the_nearer_one():
    """🔴 The rule the sidecar's honesty rests on. When two anchors sit within the measured jitter of
    the target, the packet cannot be attributed to one connection event. Taking the nearer of two
    candidates we cannot tell apart manufactures a precise answer out of a measurement that does not
    contain one — invisibly, because the output looks identical either way."""
    anchors = [(10, 1_000_000), (11, 1_000_040)]
    assert rc.associate(1_000_020 + 200.0, anchors, 200.0, 60.0) == (None, None)
    # …the same geometry with a jitter small enough to separate them DOES attribute.
    assert rc.associate(1_000_020 + 200.0, anchors, 200.0, 5.0) == (10, 1_000_000)


def test_THE_JITTER_BOUND_IS_INCLUSIVE_so_a_tie_at_exactly_the_jitter_reads_blank():
    """Two anchors exactly the measured jitter from the target are indistinguishable, not separated.

    The bound belongs on the refusing side: `jitter` is the MAD of the offset samples, so a distance
    equal to it is the typical disagreement between the two clocks, and a pick made at that distance
    is a coin toss with a number printed beside it. One pair of anchors answers both ways — blank at
    a jitter of exactly the gap, attributed once the jitter shrinks below it."""
    anchors = [(10, 1_000_000), (11, 1_000_040)]
    assert rc.associate(1_000_020 + 200.0, anchors, 200.0, 20.0) == (None, None)
    assert rc.associate(1_000_020 + 200.0, anchors, 200.0, 19.0) == (10, 1_000_000)


def test_the_anchor_arrival_is_keyed_on_THE_PAIR_because_the_counter_alone_REPEATS():
    """The event counter is a per-connection u16 that wraps at 0xFFFF, so one series holds the same
    counter more than once over a long link — which is why `associate` returns the pair and why the
    arrival lookup matches on both members. A lookup keyed on the counter alone answers with the
    first event that ever carried it, and a reader cannot see that the stamp is from hours earlier."""
    series = [(11, 1_000_000, 111_000), (11, 1_050_000, 222_000)]
    assert rc.anchor_rx_ns(series, 11, 1_050_000) == 222_000, "the pick's own event, not its namesake"
    assert rc.anchor_rx_ns(series, 11, 1_000_000) == 111_000
    assert rc.anchor_rx_ns(series, 11, 1_025_000) is None, "a pair in neither entry reaches no stamp"


def test_no_offset_no_anchors_and_no_jitter_each_yield_a_blank():
    anchors = [(10, 1_000_000)]
    assert rc.associate(1_000_200.0, anchors, None, 5.0) == (None, None)
    assert rc.associate(1_000_200.0, anchors, 200.0, None) == (None, None)
    assert rc.associate(1_000_200.0, [], 200.0, 5.0) == (None, None)


def test_the_whole_chain_end_to_end_on_a_synthetic_stream():
    """Three anchors and two ACL packets, exactly the §3 test: the expected event_counter per packet,
    and a blank on the ambiguous one."""
    m = rc.HandleMap()
    m.apply(rc.parse_hci_event(_le_conn_complete(0x0040, H10)))
    t = rc.OffsetTracker()
    anchors = []
    for counter, anchor_us in ((10, 1_000_000), (11, 1_050_000), (12, 1_100_000)):
        ev = rc.parse_hci_event(_anchor_event(0x0040, counter, anchor_us))
        anchors.append((ev["event_counter"], ev["anchor_us"]))
        t.add(anchor_us + 300.0, ev["anchor_us"])
    assert t.offset == 300.0 and t.jitter == 0.0

    handle, meas, ns = _parse_acl_pmd(_pmd_acl(0x0040, 0x00, 819_000_000_000_000))
    assert m.address(handle) == H10 and meas == 0x00
    assert rc.associate(1_051_000 + 300.0, anchors, t.offset, t.jitter) == (11, 1_050_000)

    t.add(1_100_000 + 340.0, 1_100_000)
    t.add(1_100_000 + 260.0, 1_100_000)
    close = [(20, 2_000_000), (21, 2_000_030)]
    assert rc.associate(2_000_020 + 300.0, close, t.offset, t.jitter or 40.0)[0] is None


# ─── the monitor channel and the row ──────────────────────────────────────────────────────────────


def test_a_monitor_datagram_splits_into_opcode_index_and_payload():
    body = _anchor_event(0x0040, 7, 900)
    dgram = struct.pack("<HHH", rc.MONITOR_OPCODE_EVENT, 1, len(body)) + body
    assert rc.parse_monitor_packet(dgram) == (rc.MONITOR_OPCODE_EVENT, 1, body)


def test_a_monitor_datagram_shorter_than_its_own_header_claims_is_refused():
    """Same rule as everywhere else in this file: a truncated frame is refused, not read short. The
    body would otherwise be whatever the socket buffer held next."""
    body = _anchor_event(0x0040, 7, 900)
    dgram = struct.pack("<HHH", rc.MONITOR_OPCODE_EVENT, 1, len(body) + 8) + body
    assert rc.parse_monitor_packet(dgram) is None
    assert rc.parse_monitor_packet(b"\x03\x00\x01") is None
    assert rc.parse_monitor_packet(b"") is None


class _FakeSocketModule:
    """Stands in for `socket`, so the two ways this platform can lack the capability are testable on a
    machine that HAS it — and on one that does not."""

    SOCK_RAW = 3

    def __init__(self, family=31, proto=1, fail=None):
        if family is not None:
            self.AF_BLUETOOTH = family
        if proto is not None:
            self.BTPROTO_HCI = proto
        self._fail = fail
        self.bound = None

    def socket(self, family, kind, proto):
        if self._fail:
            raise self._fail
        outer = self

        class _S:
            def bind(self, addr):
                outer.bound = addr

        return _S()


def test_a_python_without_AF_BLUETOOTH_is_UNAVAILABLE_and_not_a_crash():
    """🔴 The rig's own interpreter. `capture-host/.venv/bin/python` (3.13 standalone) has no
    Bluetooth address family, while vigil's (3.14.4) does — so this module must never touch
    `socket.AF_BLUETOOTH` at import time, or the test file becomes uncollectable on the machine it is
    written on. A missing family is one more way the capability is absent, handled like all the rest."""
    for mod in (_FakeSocketModule(family=None), _FakeSocketModule(proto=None)):
        try:
            rc.open_monitor_socket(socket_module=mod)
            raise AssertionError("should have refused")
        except rc.RadioClockUnavailable as exc:
            assert "AF_BLUETOOTH" in str(exc)


def test_a_refused_socket_is_UNAVAILABLE_rather_than_an_error_because_that_is_the_common_case():
    """No CAP_NET_RAW, no BlueZ, or a kernel without the monitor channel. The collector's answer to
    all three is the owner's §0.3: one line, exit 0, no file."""
    mod = _FakeSocketModule(fail=PermissionError(1, "Operation not permitted"))
    try:
        rc.open_monitor_socket(socket_module=mod)
        raise AssertionError("should have refused")
    except rc.RadioClockUnavailable as exc:
        assert "monitor channel" in str(exc)


def test_a_working_platform_binds_the_monitor_channel_for_every_adapter():
    mod = _FakeSocketModule()
    rc.open_monitor_socket(socket_module=mod)
    assert mod.bound == (rc.HCI_DEV_NONE, rc.HCI_CHANNEL_MONITOR)


def test_an_unmeasured_cell_is_BLANK_and_never_zero():
    """🔴 Zero is in-band for every numeric column here — a microsecond counter, an event counter and
    a nanosecond stamp can all legitimately read 0 — so a fabricated zero cannot be told from a
    measurement by any reader, ever. This is `writers._ns_col`'s argument applied to the sidecar."""
    row = rc.format_row(
        "2026-09-07T03:14:15.926",
        H10,
        0,
        819_000_000_000_000,
        0x40,
        None,
        None,
        1_700_000_000_000_000_000,
        None,
        rc.DEVICE_CLOCK_PMD,
    )
    assert row.rstrip("\n").split(";") == [
        "2026-09-07T03:14:15.926",
        H10,
        "0",
        "819000000000000",
        "64",
        "",
        "",
        "1700000000000000000",
        "",
        "pmd",
        "",
    ]
    assert len(row.rstrip("\n").split(";")) == len(rc.SIDECAR_HEADER.rstrip("\n").split(";"))
    assert ";0;" not in rc.format_row("t", H10, None, None, None, None, None, None, None, rc.DEVICE_CLOCK_NOT_PMD)


def test_the_header_is_the_columns_the_brief_names_in_the_order_it_names_them():
    assert rc.SIDECAR_HEADER == (
        "Phone timestamp;device;meas;last_sensor_ns;conn_handle;event_counter;anchor_us;vs_rx_ns;"
        "acl_rx_ns;device_clock;anchor_epoch\n"
    )


def test_the_column_set_is_APPEND_ONLY_AT_THE_TAIL():
    """`radio-clock.js` looks each column up BY NAME out of this header line, and `writers.py`'s
    OXYFRAME tuple carries the same rule for the same measured reason: appending a column there moved
    three tests that counted from the END onto different columns. Inserting one here would move every
    consumer's index silently, so the first nine stay exactly where the brief put them."""
    assert rc.SIDECAR_COLUMNS[:9] == (
        "Phone timestamp",
        "device",
        "meas",
        "last_sensor_ns",
        "conn_handle",
        "event_counter",
        "anchor_us",
        "vs_rx_ns",
        "acl_rx_ns",
    )
    assert rc.SIDECAR_COLUMNS[9:] == ("device_clock", "anchor_epoch") and len(rc.SIDECAR_COLUMNS) == 11


# ─── the enable's outcome, as three distinguishable facts ─────────────────────────────────────────


def test_the_enable_reports_THREE_distinguishable_outcomes_not_one_failure():
    """🔴 "The controller cannot do this" and "we were not allowed to ask" have different fixes and
    reach the SAME safe exit — one line, exit 0, no file. Without distinct wording the first person to
    read the log on the flashed dongle cannot tell which happened, and the failure path being safe is
    precisely why it has to be legible."""
    assert rc.describe_enable(rc.HCI_STATUS_SUCCESS) == rc.ENABLE_ENABLED
    assert rc.describe_enable(rc.HCI_STATUS_UNKNOWN_COMMAND) == rc.ENABLE_NOT_THIS_IMAGE
    refused = rc.describe_enable(None, error=PermissionError(1, "Operation not permitted"))
    assert "send refused" in refused and "Operation not permitted" in refused
    three = {rc.describe_enable(rc.HCI_STATUS_SUCCESS), rc.describe_enable(rc.HCI_STATUS_UNKNOWN_COMMAND), refused}
    assert len(three) == 3, "the three outcomes must not collapse into one another"


def test_NO_REPLY_is_its_OWN_outcome_and_neither_a_success_nor_a_refusal():
    """🔴 Measured on vigil 2026-09-07: the Holyiot controller had been wedged since 20:31 and answered
    NO HCI command at all — both the version read and the enable left on the wire and returned silence.
    The send worked; the radio did not. Calling that "refused" sends the reader to check capabilities
    and permissions, which are fine, instead of to the controller, which is hung. Four facts, four
    strings, none collapsing into another."""
    assert rc.describe_enable(None) == rc.ENABLE_NO_REPLY
    assert rc.describe_enable(None) != rc.ENABLE_ENABLED
    assert "NO REPLY" in rc.describe_enable(None)
    assert "refused" not in rc.describe_enable(None), "silence is not a refused send"
    four = {
        rc.describe_enable(rc.HCI_STATUS_SUCCESS),
        rc.describe_enable(rc.HCI_STATUS_UNKNOWN_COMMAND),
        rc.describe_enable(None),
        rc.describe_enable(None, error=PermissionError(1, "nope")),
    }
    assert len(four) == 4
    assert "0x0C" in rc.describe_enable(0x0C), "an unexpected status names itself"


def test_a_command_reply_is_matched_to_ITS_OWN_opcode_in_both_shapes():
    """Command Complete and Command Status put `opcode` at different offsets. Reading one as the other
    returns a plausible status belonging to a different command."""
    op = rc.VS_OPCODE_CONN_ANCHOR_POINT_REPORT
    complete = bytes([rc.HCI_EVT_COMMAND_COMPLETE, 4, 1]) + struct.pack("<H", op) + b"\x00"
    assert rc.parse_command_complete(complete, op) == rc.HCI_STATUS_SUCCESS
    status = bytes([rc.HCI_EVT_COMMAND_STATUS, 4, 0x01, 1]) + struct.pack("<H", op)
    assert rc.parse_command_complete(status, op) == rc.HCI_STATUS_UNKNOWN_COMMAND
    other = bytes([rc.HCI_EVT_COMMAND_COMPLETE, 4, 1]) + struct.pack("<H", 0x0C03) + b"\x00"
    assert rc.parse_command_complete(other, op) is None, "another command's reply is not ours"
    other_status = bytes([rc.HCI_EVT_COMMAND_STATUS, 4, 0x00, 1]) + struct.pack("<H", 0x0C03)
    assert rc.parse_command_complete(other_status, op) is None
    for bad in (
        b"",
        b"\x0e",
        bytes([rc.HCI_EVT_COMMAND_COMPLETE, 9, 1]),
        bytes([rc.HCI_EVT_COMMAND_COMPLETE, 2, 1, 0]),
        bytes([rc.HCI_EVT_COMMAND_STATUS, 2, 1, 0]),
        bytes([rc.HCI_EVT_LE_META, 1, 2]),
    ):
        assert rc.parse_command_complete(bad, op) is None, bad.hex()


# ─── the collector: routing a whole monitor stream ───────────────────────────────────────────────

ADAPTER = 1


def _mon(opcode, payload, index=ADAPTER):
    return opcode, index, payload


def _collector(devices=(H10,), vendor="Polar"):
    """Addresses → their DECLARED vendor, which is the shape `decide` hands over. The vendor is the
    only thing that can say a device's notifications are PMD data frames at all, so a test that wants
    the fail-closed direction passes a bare sequence instead (`test_a_bare_SEQUENCE_...`)."""
    return rc.Collector(ADAPTER, dict.fromkeys(devices, vendor))


def test_a_row_is_emitted_ONLY_for_a_device_we_configured():
    """🔴 The monitor channel carries every connection the controller has, INCLUDING a neighbour's. An
    address we did not ask for must never reach the disk — this is a capture host in a bedroom, and
    recording the neighbour's watch is not a bug we get to fix after shipping."""
    c = _collector(devices=(H10,))
    c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _le_conn_complete(0x0040, H10)), host_ns=1)
    c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _le_conn_complete(0x0041, VERITY)), host_ns=2)
    for counter, us in ((10, 1_000_000), (11, 1_050_000), (12, 1_100_000)):
        c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _anchor_event(0x0040, counter, us)), host_ns=(us + 300) * 1000)

    ours = c.feed(*_mon(rc.MONITOR_OPCODE_ACL_RX, _pmd_acl(0x0040, 0x00, 819_000_000_000_000)), host_ns=1_060_300_000)
    assert ours is not None and ours[0] == H10
    theirs = c.feed(*_mon(rc.MONITOR_OPCODE_ACL_RX, _pmd_acl(0x0041, 0x00, 5)), host_ns=1_060_300_000)
    assert theirs is None, "a configured-elsewhere device is not ours to record"
    assert c.rows == 1


def test_traffic_from_ANOTHER_ADAPTER_is_ignored():
    """The monitor channel is bound to HCI_DEV_NONE and carries every controller on the box — the
    Sena, the Holyiot, a phone tether. Only the one we were pointed at is ours."""
    c = _collector()
    c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _le_conn_complete(0x0040, H10), index=ADAPTER + 1), host_ns=1)
    assert len(c.handles) == 0
    assert c.feed(*_mon(rc.MONITOR_OPCODE_ACL_RX, _pmd_acl(0x0040, 0x00, 5), index=ADAPTER + 1), host_ns=2) is None


def test_an_UNKNOWN_handle_emits_nothing_rather_than_guessing_a_device():
    """The collector may start mid-connection. A packet whose handle we never saw connect cannot be
    attributed, and a row we cannot attribute is worse than no row."""
    c = _collector()
    assert c.feed(*_mon(rc.MONITOR_OPCODE_ACL_RX, _pmd_acl(0x0040, 0x00, 5)), host_ns=1) is None
    assert c.rows == 0


def test_a_DISCONNECT_drops_the_handle_AND_its_anchors():
    """Anchors belong to a connection, not to a number. The controller reuses handles, so keeping the
    old series would associate a new connection's packets with the previous one's events — the handle
    map's own trap, one level down."""
    c = _collector(devices=(H10, VERITY))
    c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _le_conn_complete(0x0040, H10)), host_ns=1)
    for counter, us in ((10, 1_000_000), (11, 1_050_000), (12, 1_100_000)):
        c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _anchor_event(0x0040, counter, us)), host_ns=(us + 300) * 1000)
    assert c._anchors[0x40]
    assert c._last_counter[0x40] == 12
    c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _disconnect(0x0040)), host_ns=9)
    assert 0x40 not in c._anchors and 0x40 not in c._last_counter

    # The same handle, now the Verity: its packet must not borrow the H10's anchors.
    c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _le_conn_complete(0x0040, VERITY)), host_ns=10)
    row = c.feed(*_mon(rc.MONITOR_OPCODE_ACL_RX, _pmd_acl(0x0040, 0x01, 77)), host_ns=1_060_300_000)
    assert row[0] == VERITY
    assert row[4] is None and row[5] is None, "no anchors for this connection yet — blank, not the H10's"


def test_MISSED_anchors_are_COUNTED_and_never_interpolated():
    """The report is DISCARDABLE by design — the controller drops it under host-buffer pressure and
    overwrites it if the host does not read in time — so gaps in `event_counter` are expected, not
    corruption. They are telemetry. Inventing the missing anchors would be fabricating the very
    measurement this sidecar exists to provide."""
    c = _collector()
    c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _le_conn_complete(0x0040, H10)), host_ns=1)
    for counter in (10, 11, 15, 16):
        c.feed(
            *_mon(rc.MONITOR_OPCODE_EVENT, _anchor_event(0x0040, counter, counter * 1000)), host_ns=counter * 1_000_000
        )
    assert c.missed_anchors == 3, "12, 13 and 14 never arrived"
    assert len(c._anchors[0x40]) == 4, "and were not invented to fill the series"


def test_the_event_counter_WRAPS_at_0xFFFF_and_that_is_one_step_not_65535_misses():
    c = _collector()
    c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _le_conn_complete(0x0040, H10)), host_ns=1)
    for counter in (0xFFFE, 0xFFFF, 0x0000, 0x0001):
        c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _anchor_event(0x0040, counter, counter + 1)), host_ns=1)
    assert c.missed_anchors == 0


def test_the_anchor_series_is_BOUNDED_because_a_night_is_millions_of_events():
    c = _collector()
    c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _le_conn_complete(0x0040, H10)), host_ns=1)
    for counter in range(rc.ANCHOR_WINDOW + 50):
        c.feed(
            *_mon(rc.MONITOR_OPCODE_EVENT, _anchor_event(0x0040, counter, counter * 1000)), host_ns=counter * 1_000_000
        )
    assert len(c._anchors[0x40]) == rc.ANCHOR_WINDOW


def test_an_unrecognised_opcode_and_an_unparsable_event_change_nothing():
    c = _collector()
    assert c.feed(0x63, ADAPTER, b"\x00\x01\x02", host_ns=1) is None
    assert c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, b"\x0e\x04\x01\x03\x0c\x00"), host_ns=1) is None
    assert c.feed(*_mon(rc.MONITOR_OPCODE_ACL_TX, _pmd_acl(0x0040, 0x00, 5)), host_ns=1) is None
    assert len(c.handles) == 0 and c.rows == 0


def test_the_row_carries_the_association_AND_the_anchors_own_host_receive_stamp():
    """\U0001f534 `vs_rx_ns` is the column \u00a74 of the brief defines `ctrl_host_offset` on, and it stood
    blank in every row the collector ever wrote while the collector HELD the value: the anchor's host
    stamp is what `self.offsets.add` already consumes. The two host stamps are different reads of
    different events — the anchor report arrives at the connection event, the ACL packet after it —
    so `acl_rx_ns` was never a stand-in for this one."""
    c = _collector()
    c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _le_conn_complete(0x0040, H10)), host_ns=1)
    for counter, us in ((10, 1_000_000), (11, 1_050_000), (12, 1_100_000)):
        c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _anchor_event(0x0040, counter, us)), host_ns=(us + 300) * 1000)
    address, meas, ns, handle, counter, anchor_us, vs_rx, acl_rx, device_clock, anchor_epoch = c.feed(
        *_mon(rc.MONITOR_OPCODE_ACL_RX, _pmd_acl(0x0040, 0x00, 819_000_000_000_000)), host_ns=1_051_300_000
    )
    assert (address, meas, ns, handle) == (H10, 0x00, 819_000_000_000_000, 0x40)
    assert (counter, anchor_us) == (11, 1_050_000)
    assert vs_rx == 1_050_300_000, "the stamp of the anchor it associated to, not of the ACL packet"
    assert acl_rx == 1_051_300_000 and acl_rx != vs_rx, "two reads of two events, 1 ms apart"
    assert anchor_epoch == 1, "one Connection Complete was seen, so this row sits in the first generation"
    assert device_clock == rc.DEVICE_CLOCK_PMD, "an H10 ECG frame's stamp IS the device's own clock"
    row = rc.format_row(
        "2026-09-07T03:00:00.000",
        address,
        meas,
        ns,
        handle,
        counter,
        anchor_us,
        vs_rx,
        acl_rx,
        device_clock,
        anchor_epoch,
    )
    assert row.count(";") == 10 and ";;" not in row, "every column on THIS row was measured, so none of them is blank"
    assert row.split(";")[7] == "1050300000", "field 8 of the sidecar schema is vs_rx_ns"


def test_an_UNATTRIBUTED_row_blanks_the_association_AND_its_stamp_together():
    """\u2205 A row carrying an `anchor_us` and a blank `vs_rx_ns` would say the offset's own input is
    missing for a row the offset placed. The three cells answer one question between them, so they go
    blank together or not at all — and the ACL packet's own stamp is unaffected, because the host did
    receive THAT."""
    c = _collector()
    c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _le_conn_complete(0x0040, H10)), host_ns=1)
    for counter, us in ((10, 1_000_000), (11, 1_050_000), (12, 1_100_000)):
        c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _anchor_event(0x0040, counter, us)), host_ns=(us + 300) * 1000)
    row_t = c.feed(*_mon(rc.MONITOR_OPCODE_ACL_RX, _pmd_acl(0x0040, 0x00, 7)), host_ns=900_200_000)
    counter, anchor_us, vs_rx, acl_rx = row_t[4], row_t[5], row_t[6], row_t[7]
    assert len(row_t) == 10, "the row grew a generation column, and this test reads the whole row"
    assert (counter, anchor_us, vs_rx) == (None, None, None), "before every anchor: nothing to attribute"
    assert acl_rx == 900_200_000, "the packet's own arrival is still a measurement"
    cells = rc.format_row("t", *row_t).split(";")
    assert cells[5] == "" and cells[6] == "" and cells[7] == "", "blank, and never a 0"


def test_anchor_rx_ns_returns_the_stamp_of_the_entry_the_pair_identifies():
    anchors = [(10, 1_000_000, 1_000_300_000), (11, 1_050_000, 1_050_300_000)]
    assert rc.anchor_rx_ns(anchors, 11, 1_050_000) == 1_050_300_000
    assert rc.anchor_rx_ns(anchors, 10, 1_000_000) == 1_000_300_000


def test_anchor_rx_ns_blanks_for_an_unattributed_packet_and_for_an_evicted_entry():
    """\u2205 Three sources, one statement. `associate` declined, or the window has already dropped
    the entry, or the series never held it: in all three the host stamp of the anchor this row sits on
    is not a number this collector can produce."""
    anchors = [(10, 1_000_000, 1_000_300_000)]
    assert rc.anchor_rx_ns(anchors, None, None) is None, "associate declined to attribute"
    assert rc.anchor_rx_ns(anchors, 10, None) is None, "half an identity identifies nothing"
    assert rc.anchor_rx_ns(anchors, 9, 950_000) is None, "evicted by the bounded window"
    assert rc.anchor_rx_ns([], 10, 1_000_000) is None, "a series that never held it"


def test_anchor_rx_ns_takes_BOTH_halves_of_the_identity_so_a_WRAPPED_counter_cannot_pull_the_wrong_stamp():
    """\U0001f534 The event counter is a u16, so a long enough window holds the same counter twice. A
    lookup on the counter alone would hand the row a host stamp from a connection event one wrap
    earlier — a precise number out of a read that does not contain one. The microsecond anchor
    separates them, and `reversed` prefers the most recent of two identical pairs."""
    anchors = [(7, 1_000_000, 1_000_300_000), (7, 44_536_000, 44_536_300_000)]
    assert rc.anchor_rx_ns(anchors, 7, 44_536_000) == 44_536_300_000
    assert rc.anchor_rx_ns(anchors, 7, 1_000_000) == 1_000_300_000
    assert rc.anchor_rx_ns(anchors, 7, 2_000_000) is None, "the counter alone is not an identity"


def test_a_RECONNECT_NAMES_A_NEW_GENERATION_and_the_rows_after_it_say_so():
    """🔴 The row this closes: a radio-clock file holds multi-hour gaps in its anchor sequence and
    nothing marked them, so a consumer built ONE axis over the whole file and interpolated a
    correction inside the gap from two anchors hours apart. `anchor_us` is a controller counter whose
    epoch survives no reset, and a re-establishment starts a new series on it — so the generation is
    what tells a reader where to cut (row
    2026-11-01-the-radio-anchor-sequence-interpolates-across-a-link-gap)."""
    c = _connected(_collector(), 0x0040, H10)
    for counter, us in ((10, 1_000_000), (11, 1_050_000)):
        c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _anchor_event(0x0040, counter, us)), host_ns=(us + 300) * 1000)
    first = c.feed(*_mon(rc.MONITOR_OPCODE_ACL_RX, _pmd_acl(0x0040, 0x00, 5)), host_ns=1_051_300_000)
    assert first[9] == 1
    c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _disconnect(0x0040)), host_ns=2_000_000_000)
    c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _le_conn_complete(0x0040, H10)), host_ns=3_000_000_000)
    for counter, us in ((0, 9_000_000), (1, 9_050_000)):
        c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _anchor_event(0x0040, counter, us)), host_ns=(us + 300) * 1000)
    second = c.feed(*_mon(rc.MONITOR_OPCODE_ACL_RX, _pmd_acl(0x0040, 0x00, 6)), host_ns=9_051_300_000)
    assert second[9] == 2, "the second establishment is a second generation, and the row says which"
    assert first[9] != second[9], (
        "which is the whole point: a reader that cuts the axis where this column changes never "
        "interpolates across the gap"
    )


def test_A_KIND_THIS_COLLECTOR_DOES_NOT_KNOW_reaches_no_table_at_all(monkeypatch):
    """The parser answers three kinds today, and the guard is there for the fourth.

    ⚠️ THE GUARD BECAME UNREACHABLE THROUGH THE PARSER when the connect branch landed: before it,
    a Connection Complete fell through to this line, and now it returns above. The line stays, and
    a patched parser is how it keeps a test: a kind added to the parser tomorrow must leave the
    anchor table, the counter table and the generation dict alone rather than reach the unpacking
    below it, which reads three fields an unknown event does not carry."""
    c = _connected(_collector(), 0x0040, H10)
    monkeypatch.setattr(rc, "parse_hci_event", lambda payload: {"kind": "le_phy_update", "handle": 0x0040})
    c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _anchor_event(0x0040, 10, 1_000_000)), host_ns=1_000_300_000)
    assert c._anchors == {}, "an unknown kind records no anchor, and the bytes behind it are not consulted"
    assert c._last_counter == {}, "and moves no counter, so the missed-anchor count cannot drift on it"
    assert c.link_epochs == {H10: 1}, "and starts no generation: the one epoch is the connect that opened"
    assert c.missed_anchors == 0


def test_a_CONNECT_WE_DID_NOT_ASK_FOR_reaches_no_generation_either():
    """The monitor channel carries the neighbour's connections too. None of them is ours to count, for
    the same reason none of them is ours to write: an address we did not configure must leave no trace
    at all, not even a key in a telemetry dict."""
    c = _collector(devices=(H10,))
    c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _le_conn_complete(0x0041, VERITY)), host_ns=1)
    assert c.link_epochs == {}, "the neighbour's link is not a generation of ours"
    c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _le_conn_complete(0x0040, H10)), host_ns=2)
    assert c.link_epochs == {H10: 1}


def test_NON_PMD_traffic_on_our_own_link_emits_nothing():
    """Most of what crosses a live link is not PMD data: the control-point writes that start a stream,
    battery notifications, the CCCD enables. They arrive on the SAME handle, from a device we DID
    configure, so nothing upstream filters them — and a row for one would carry a `last_sensor_ns`
    read out of bytes that are not a timestamp."""
    c = _collector()
    c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _le_conn_complete(0x0040, H10)), host_ns=1)
    battery = bytes([rc.ATT_HANDLE_VALUE_NOTIFICATION]) + struct.pack("<H", 0x002B) + b"\x63"
    l2cap = struct.pack("<HH", len(battery), rc.L2CAP_CID_ATT) + battery
    packet = struct.pack("<HH", (0x02 << 12) | 0x0040, len(l2cap)) + l2cap
    assert c.feed(*_mon(rc.MONITOR_OPCODE_ACL_RX, packet), host_ns=5) is None
    assert c.feed(*_mon(rc.MONITOR_OPCODE_ACL_RX, b"\x40\x20\x02\x00\xff\xff"), host_ns=6) is None
    assert c.rows == 0, "a link we DO record still only yields rows for PMD frames"


# ─── the sidecar file ─────────────────────────────────────────────────────────────────────────────


def test_the_sidecar_is_named_by_ADDRESS_because_that_is_the_identity(tmp_path):
    """BLE identity is address-only — a local name is advertising data any device may claim, and this
    repo has a standing ruling on it. The colons go so the name is portable."""
    assert rc.sidecar_name("20260907T030000", "aa:bb:cc:dd:e0:60") == "20260907T030000_AA-BB-CC-DD-E0-60_RADIOCLOCK.csv"


def test_a_new_file_gets_the_header_and_a_resumed_one_does_not(tmp_path):
    p = str(tmp_path / "s.csv")
    w = rc.SidecarWriter(p)
    w.write(rc.format_row("t", H10, 0, 5, 64, 11, 1_050_000, None, 7, rc.DEVICE_CLOCK_PMD))
    w.close()
    again = rc.SidecarWriter(p)
    again.write(rc.format_row("u", H10, 0, 6, 64, 12, 1_100_000, None, 8, rc.DEVICE_CLOCK_PMD))
    again.close()
    lines = open(p, encoding="utf-8").read().splitlines()
    assert lines[0] == rc.SIDECAR_HEADER.rstrip("\n")
    assert len(lines) == 3, "a resumed capture appends and does NOT repeat the header"


def test_a_TORN_TAIL_from_a_power_cut_is_truncated_and_not_left_to_corrupt_the_next_row(tmp_path):
    """The capture host loses power mid-write. The half-line must go, or the row appended after it is
    silently glued onto the fragment and parses as neither."""
    p = tmp_path / "s.csv"
    p.write_text(
        rc.SIDECAR_HEADER + "t;%s;0;5;64;11;1050000;1050300;7;pmd;1\nu;%s;0;6;64" % (H10, H10),
        encoding="utf-8",
    )
    w = rc.SidecarWriter(str(p))
    w.write(rc.format_row("v", H10, 0, 7, 64, 13, 1_150_000, 1_150_300, 9, rc.DEVICE_CLOCK_PMD, 1))
    w.close()
    lines = p.read_text(encoding="utf-8").splitlines()
    assert len(lines) == 3
    assert lines[1].startswith("t;") and lines[2].startswith("v;")
    assert all(line.count(";") == 10 for line in lines[1:]), "every surviving row is whole"


def test_an_EMPTY_file_is_rewritten_with_a_header_rather_than_appended_to(tmp_path):
    p = tmp_path / "s.csv"
    p.write_text("", encoding="utf-8")
    w = rc.SidecarWriter(str(p))
    w.close()
    assert p.read_text(encoding="utf-8") == rc.SIDECAR_HEADER


def test_a_file_torn_before_its_FIRST_newline_is_truncated_to_nothing_and_re_headered(tmp_path):
    p = tmp_path / "s.csv"
    p.write_text("Phone timestamp;device;me", encoding="utf-8")
    w = rc.SidecarWriter(str(p))
    w.close()
    assert p.read_text(encoding="utf-8") == rc.SIDECAR_HEADER


def test_flush_and_close_never_raise_on_a_closed_handle(tmp_path):
    """Telemetry must never take the capture down with it — and this runs as its own unit precisely so
    it cannot, but the writer keeps the same discipline."""
    w = rc.SidecarWriter(str(tmp_path / "s.csv"))
    w.close()
    w.flush()
    w.close()


def test_a_close_that_FAILS_is_swallowed_because_the_night_is_already_written(tmp_path):
    """The real case is ENOSPC on the final flush-to-disk, not a double close (which Python makes a
    no-op). By the time close() runs the rows are already out; raising here would turn a full disk into
    a traceback from a telemetry sidecar, which is precisely the blast radius this file must not have."""

    class _Failing:
        closed = False

        def flush(self):
            raise OSError(28, "No space left on device")

        def close(self):
            raise OSError(28, "No space left on device")

        def write(self, _):
            pass

    w = rc.SidecarWriter(str(tmp_path / "s.csv"))
    w._fh = _Failing()
    w.close()  # must not raise


# ─── the run loop ─────────────────────────────────────────────────────────────────────────────────


def _stream(anchors=((10, 1_000_000), (11, 1_050_000), (12, 1_100_000)), acls=((1_051_300_000,),)):
    """A synthetic monitor stream: one connect, some anchors, then some ACL packets."""
    out = [(rc.MONITOR_OPCODE_EVENT, ADAPTER, _le_conn_complete(0x0040, H10), 1)]
    for counter, us in anchors:
        out.append((rc.MONITOR_OPCODE_EVENT, ADAPTER, _anchor_event(0x0040, counter, us), (us + 300) * 1000))
    for i, (host_ns,) in enumerate(acls):
        out.append((rc.MONITOR_OPCODE_ACL_RX, ADAPTER, _pmd_acl(0x0040, 0x00, 819_000_000_000_000 + i), host_ns))
    return out


def test_A_RUN_ROLLS_A_DEVICES_FILE_AT_MIDNIGHT_SO_NO_FINISHED_NIGHT_STAYS_OPEN(tmp_path):
    """Residue `2026-11-06-a-radio-clock-log-holds-a-finished-night-open`. MEASURED on the capture box
    2026-11-06: one log per device per run, opened at 06:50 the day before, still wrote at 11:00 and held
    that night's folder open (board #3840). Two rows 24 h apart now go to two files."""
    opened = []

    def open_writer(address, when):
        opened.append(address)
        return rc.SidecarWriter(str(tmp_path / rc.sidecar_name(f"2026090{len(opened)}T030000", address)))

    day = 86_400 * 10**9
    acls = ((1_051_300_000,), (1_101_300_000,), (1_051_300_000 + day,), (1_051_300_000 + 2 * day,))
    got = rc.run(_stream(acls=acls), _collector(), open_writer)
    assert opened == [H10, H10, H10] and got["rows"] == 4
    assert got["rolled"] == 2, "each midnight counts once, so a run across two midnights rolls twice"
    first = (tmp_path / rc.sidecar_name("20260901T030000", H10)).read_text(encoding="utf-8").splitlines()
    second = (tmp_path / rc.sidecar_name("20260902T030000", H10)).read_text(encoding="utf-8").splitlines()
    third = (tmp_path / rc.sidecar_name("20260903T030000", H10)).read_text(encoding="utf-8").splitlines()
    assert len(first) == 3 and len(second) == 2 and len(third) == 2, "two rows on the first date, one on each next"
    assert first[1][:10] == first[2][:10] != second[1][:10]


def test_run_writes_one_file_per_device_and_reports_its_telemetry(tmp_path):
    made = {}

    def open_writer(address, when):
        made[address] = rc.SidecarWriter(str(tmp_path / rc.sidecar_name("20260907T030000", address)))
        return made[address]

    got = rc.run(_stream(acls=((1_051_300_000,), (1_101_300_000,))), _collector(), open_writer)
    assert got["rows"] == 2 and got["devices"] == [H10]
    assert got["missed_anchors"] == 0 and got["offset_samples"] == 3
    body = (tmp_path / rc.sidecar_name("20260907T030000", H10)).read_text(encoding="utf-8")
    lines = body.splitlines()
    assert lines[0] == rc.SIDECAR_HEADER.rstrip("\n")
    assert len(lines) == 3
    assert all(line.count(";") == 10 for line in lines[1:])
    assert lines[1].split(";")[1] == H10
    assert got["no_device_clock"] == {} and got["not_a_pmd_frame"] == {}, (
        "every row here IS a PMD data frame from a declared Polar device"
    )


def test_a_device_that_sends_NO_PMD_FRAME_never_causes_a_file_to_exist(tmp_path):
    """🔴 §0.3 applied per device rather than only per box: absence is the absence of a FILE. An empty
    sidecar with a header would read as "we watched this device and it fell silent", which is a
    measurement — and a different, worse statement than "we have nothing on it"."""
    calls = []

    def open_writer(address, when):
        calls.append(address)
        raise AssertionError("must not be called")

    got = rc.run(_stream(acls=()), _collector(), open_writer)
    assert got["rows"] == 0 and got["devices"] == [] and calls == []
    assert list(tmp_path.iterdir()) == []


def test_the_writers_are_CLOSED_even_when_the_stream_raises(tmp_path):
    """A capture ends by being killed, so the finally is the normal path, not the exceptional one.
    Rows buffered and never flushed would lose the tail of every night."""
    opened = []

    def open_writer(address, when):
        w = rc.SidecarWriter(str(tmp_path / rc.sidecar_name("s", address)))
        opened.append(w)
        return w

    def exploding():
        yield from _stream()
        raise KeyboardInterrupt

    try:
        rc.run(exploding(), _collector(), open_writer)
    except KeyboardInterrupt:  # deliberate: the interrupt IS the subject — it must reach the caller
        pass  # while `run`'s finally still closes the writers
    assert len(opened) == 1
    body = (tmp_path / rc.sidecar_name("s", H10)).read_text(encoding="utf-8")
    assert len(body.splitlines()) == 2, "the row written before the interrupt survived"


def test_run_flushes_periodically_so_a_kill_9_does_not_lose_the_whole_night(tmp_path):
    flushes = []

    class _Counting(rc.SidecarWriter):
        def flush(self):
            flushes.append(self.rows)
            super().flush()

    def open_writer(address, when):
        return _Counting(str(tmp_path / rc.sidecar_name("s", address)))

    acls = tuple((1_051_300_000 + i,) for i in range(5))
    rc.run(_stream(acls=acls), _collector(), open_writer, flush_every=2)
    assert flushes[:2] == [2, 4], "flushed on the interval, not only at the end"


def test_the_DEFAULT_flush_interval_is_the_one_a_caller_that_passes_nothing_gets(tmp_path):
    """The test above names its own interval, so the DEFAULT is unasserted and may be any number at
    all. A night runs under the default, which is the only interval that decides how much of it a
    `kill -9` loses, so the default is pinned at the row it fires on rather than left to the
    signature."""
    flushes = []

    class _Counting(rc.SidecarWriter):
        def flush(self):
            flushes.append(self.rows)
            super().flush()

    acls = tuple((1_051_300_000 + i,) for i in range(64))
    rc.run(_stream(acls=acls), _collector(), lambda a, _when: _Counting(str(tmp_path / rc.sidecar_name("s", a))))
    assert flushes == [64, 64], (
        "the 64th row flushed, and `close` flushed the same 64 again. ONE entry means the close did "
        "it alone, which happens under EVERY interval — so `flushes[0] == 64` asserts nothing"
    )


def test_the_writer_trims_COLUMNS_and_never_CHARACTERS_inside_the_last_one(tmp_path):
    """`write` strips the row's own line terminator, so a trimmed row cannot carry a newline into the
    middle of a line. It strips THAT and nothing else: stripping all trailing whitespace would edit
    the last cell's content, and a sidecar row is the bytes its formatter wrote."""
    path = str(tmp_path / rc.sidecar_name("s", "AA:BB"))
    w = rc.SidecarWriter(path)
    w.write(";".join(["x"] * (len(rc.SIDECAR_COLUMNS) - 1) + ["trailing "]) + "\n")
    w.close()
    with open(path, encoding="utf-8") as fh:
        last = fh.read().splitlines()[-1]
    assert last.endswith(";trailing "), last


def test_the_missed_anchor_count_reaches_the_caller_as_TELEMETRY(tmp_path):
    def open_writer(address, when):
        return rc.SidecarWriter(str(tmp_path / rc.sidecar_name("s", address)))

    got = rc.run(_stream(anchors=((10, 1_000_000), (11, 1_050_000), (15, 1_100_000))), _collector(), open_writer)
    assert got["missed_anchors"] == 3, "12, 13, 14 — reported, never interpolated"


def test_phone_ts_matches_the_writer_the_rest_of_the_corpus_uses():
    """One formatter, not two: the column exists so a reader who only knows *_PMDARRIVAL.csv can read
    this file, and a second implementation would eventually disagree on a boundary.

    🔴 THE FRAME IS ANCHORED ON THE INSTANT BEING ASKED ABOUT — Tern batch 44 K4 F2 (board #11266).
    This assertion read `rc.phone_ts(ns)` while the parameter had the LIVE zone as its default, so it
    pinned the rewinding path as this function's answer. A frame anchored on `ns` renders `ns` in the
    offset in force AT `ns`, which is what `datetime.fromtimestamp` means, so the formatter check is
    the same check — and it now says nothing about a frame-less call, because there is none."""
    import datetime as _dt

    import writers

    ns = 1_757_300_000_123_000_000
    frame = localstamp.CivilFrame(ns / 1e9)
    assert rc.phone_ts(ns, frame) == writers._phone_ts(_dt.datetime.fromtimestamp(ns / 1e9))
    assert frame.shifted_rows == 0, "a frame anchored on the instant it renders can never disagree"


# ─── feature detection: every way this box cannot, named ─────────────────────────────────────────


def _sysfs(tmp_path, mapping):
    root = tmp_path / "bt"
    root.mkdir(exist_ok=True)
    for name, addr in mapping.items():
        d = root / name
        d.mkdir(exist_ok=True)
        (d / "address").write_text(addr + "\n", encoding="utf-8")
    return str(root)


CFG = {
    "adapter": "AA:BB:CC:DD:E0:33",
    "radio_clock": {"enabled": True},
    "devices": [{"address": H10, "name": "Polar H10"}],
}


def test_the_adapter_is_resolved_by_ADDRESS_not_by_hciN(tmp_path):
    """🔴 The standing ruling: BLE identity is address-only. `hciN` is an enumeration order that
    changes when a dongle is re-plugged, so pinning by index is how a box records the wrong radio."""
    sysfs = _sysfs(tmp_path, {"hci0": "AA:BB:CC:DD:EE:FF", "hci1": "AA:BB:CC:DD:E0:33"})
    assert rc.adapter_index("aa:bb:cc:dd:e0:33", sysfs) == 1
    assert rc.adapter_index("AA:BB:CC:DD:EE:FF", sysfs) == 0
    assert rc.adapter_index("00:00:00:00:00:00", sysfs) is None
    assert rc.adapter_index("", sysfs) is None and rc.adapter_index(None, sysfs) is None
    assert rc.adapter_index(H10, str(tmp_path / "no-such-dir")) is None


def test_a_malformed_sysfs_entry_is_skipped_rather_than_raising(tmp_path):
    root = tmp_path / "bt"
    root.mkdir()
    # `/sys/class/bluetooth` is not only controllers — a BNEP or a rfcomm node sits there too, and it
    # sorts before hci*, so it is the FIRST thing the scan sees on a real box.
    (root / "bnep0").mkdir()
    (root / "hcinotanumber").mkdir()
    (root / "hcinotanumber" / "address").write_text(H10 + "\n", encoding="utf-8")
    (root / "not-an-adapter").mkdir()
    (root / "hci9").mkdir()  # no address file at all
    assert rc.adapter_index(H10, str(root)) is None


def test_the_address_is_read_from_the_KERNEL_first_with_sysfs_as_the_fallback():
    """🔴 `/sys/class/bluetooth/hciN/address` is ABSENT on kernel 7.0 for EVERY adapter — measured on
    vigil 2026-10-30, and by `tepna-btattach.sh:85-108` on 2026-09-12. A sysfs-only reader reports
    "no controller with address ... is present" about a radio that is plugged in, up and correct,
    which is how the collector came to exit 0 writing nothing on an armed box."""
    seen = []

    def kernel(index):
        seen.append(index)
        return "aa:bb:cc:dd:ee:ff" if index == 2 else None

    def unknown(index, sysfs):
        return None

    got = rc.controller_address(2, rc.SYSFS_BLUETOOTH, kernel_reader=kernel, sysfs_reader=unknown)
    assert got == "AA:BB:CC:DD:EE:FF", "the kernel answers, and the answer is upper-cased"
    assert seen == [2], "the kernel is asked first, and about this index only"
    fallback = rc.controller_address(
        1, rc.SYSFS_BLUETOOTH, kernel_reader=kernel, sysfs_reader=lambda i, s: "11:22:33:44:55:66"
    )
    assert fallback == "11:22:33:44:55:66", "sysfs still answers where the kernel cannot"
    assert rc.controller_address(1, rc.SYSFS_BLUETOOTH, kernel_reader=kernel, sysfs_reader=unknown) is None


def test_the_kernel_is_not_asked_about_a_sysfs_tree_that_is_not_the_real_one(tmp_path):
    """A `sysfs` other than the real tree means the caller is describing a DIFFERENT box. Answering
    that from THIS box's kernel mixes two boxes, and that is how a test passes on the dev machine and
    fails on the capture box."""
    sysfs = _sysfs(tmp_path, {"hci0": "AA:BB:CC:DD:EE:FF"})
    assert rc.controller_address(0, sysfs) == "AA:BB:CC:DD:EE:FF"
    assert rc.adapter_index("aa:bb:cc:dd:ee:ff", sysfs) == 0


def test_a_connection_device_is_not_a_controller(tmp_path):
    """⚠️ `/sys/class/bluetooth` LISTS CONNECTION DEVICES TOO — measured on vigil 2026-10-30:
    `hci0:2048` sits beside `hci0`, `hci1` and `hci2`. The name starts with `hci`, so a prefix test
    takes it for a controller, and `int(name[3:])` raises on `0:2048`. A connection device publishes
    the REMOTE end's address where it publishes one, so reading it as a controller is wrong even when
    the name happens to parse."""
    sysfs = _sysfs(tmp_path, {"hci0": "AA:BB:CC:DD:EE:FF", "hci0:2048": H10, "hci2": "11:22:33:44:55:66"})
    assert rc.controller_indices(sysfs) == [0, 2]
    assert rc.adapter_index(H10, sysfs) is None, "the peer address of a connection is not an adapter"
    assert rc.adapter_index("11:22:33:44:55:66", sysfs) == 2
    assert rc.controller_indices(str(tmp_path / "no-such-dir")) == []


def test_one_unreadable_controller_does_not_end_the_scan(tmp_path):
    """The old reader returned None from INSIDE the loop whenever a name it had accepted would not
    parse, so one oddity hid every controller after it."""
    root = tmp_path / "bt"
    root.mkdir()
    (root / "hci0").mkdir()  # no address file at all, as on kernel 7.0
    (root / "hci3").mkdir()
    (root / "hci3" / "address").write_text(H10 + "\n", encoding="utf-8")
    assert rc.adapter_index(H10, str(root)) == 3


def test_the_all_zero_address_is_unknown_never_an_identity(tmp_path):
    """An unprogrammed Zephyr build reports `00:00:00:00:00:00`
    (`briefs/ZEPHYR-INSTRUMENT-2026-08-23-BRIEF.md`), so it is unknown: a configured zero must not
    pin whichever adapter answered first."""
    assert rc.format_bdaddr(b"\x00\x00\x00\x00\x00\x00") is None
    assert rc.format_bdaddr(b"\xff\xee\xdd\xcc\xbb\xaa") == "AA:BB:CC:DD:EE:FF", "little-endian"
    assert rc.format_bdaddr(b"\x01\x02\x03") is None, "a short read is not an address"
    sysfs = _sysfs(tmp_path, {"hci0": "00:00:00:00:00:00"})
    assert rc.address_from_sysfs(0, sysfs) is None
    assert rc.adapter_index("00:00:00:00:00:00", sysfs) is None


def test_an_empty_address_file_is_unknown_not_a_match(tmp_path):
    """An empty read is the shape `tepna-btattach.sh` warns about: a caller comparing it against the
    wanted address concludes "wrong identity" about a controller that is correct."""
    root = tmp_path / "bt"
    root.mkdir()
    (root / "hci0").mkdir()
    (root / "hci0" / "address").write_text("\n", encoding="utf-8")
    assert rc.address_from_sysfs(0, str(root)) is None
    assert rc.adapter_index("", str(root)) is None


def test_DISABLED_by_default_is_the_first_thing_checked(tmp_path):
    """Default OFF, opt-in by config — §0.2. A box that never asked for this must not have its
    controller probed, so the flag is read before anything touches a radio."""
    sysfs = _sysfs(tmp_path, {"hci1": "AA:BB:CC:DD:E0:33"})

    def _never(_index):
        raise AssertionError("must not probe a box that did not opt in")

    index, devices, why = rc.decide({"radio_clock": {"enabled": False}}, sysfs, probe=_never)
    assert index is None and devices == {} and "enabled is false" in why
    assert rc.decide({}, sysfs, probe=_never)[2] is not None


def test_every_way_this_box_CANNOT_is_named_and_none_reads_like_another(tmp_path):
    """🔴 They all reach the same outcome — one line, exit 0, no file — so without distinct wording the
    reader cannot tell "this dongle is unplugged" from "this controller is not Nordic" from "the
    firmware does not have the command". Each has a different fix."""
    sysfs = _sysfs(tmp_path, {"hci1": "AA:BB:CC:DD:E0:33"})
    whys = set()

    _, _, why = rc.decide(
        dict(CFG, adapter="99:99:99:99:99:99"), sysfs, probe=lambda i: (rc.NORDIC_COMPANY_ID, 0, None)
    )
    assert "is present" in why
    whys.add(why)

    _, _, why = rc.decide(dict(CFG, devices=[]), sysfs, probe=lambda i: (rc.NORDIC_COMPANY_ID, 0, None))
    assert "no devices" in why
    whys.add(why)

    _, _, why = rc.decide(CFG, sysfs, probe=lambda i: (10, 0, None))
    assert "not Nordic" in why and "common case, not an error" in why
    whys.add(why)

    _, _, why = rc.decide(CFG, sysfs, probe=lambda i: (rc.NORDIC_COMPANY_ID, rc.HCI_STATUS_UNKNOWN_COMMAND, None))
    assert "not this image" in why
    whys.add(why)

    _, _, why = rc.decide(CFG, sysfs, probe=lambda i: (rc.NORDIC_COMPANY_ID, None, None))
    assert "NO REPLY" in why, "a wedged controller is its own fact"
    whys.add(why)

    def _refuse(_i):
        raise rc.RadioClockUnavailable("cannot open the HCI monitor channel: EPERM")

    _, _, why = rc.decide(CFG, sysfs, probe=_refuse)
    assert "unavailable" in why
    whys.add(why)

    # 🔴 An ABSENT manufacturer is not the value "not Nordic" (Shrike #9500). A controller that
    # answers Read Local Version with nothing, and one that answers a non-success status, both arrive
    # here as `manufacturer=None`, and neither decides the vendor.
    _, _, why = rc.decide(CFG, sysfs, probe=lambda i: (None, None, None))
    assert "did not report a manufacturer" in why and "UNKNOWN" in why
    assert "no reply" in why, "the silent controller names its own reason"
    assert "not Nordic" not in why, "absence must never borrow the decided-vendor line"
    whys.add(why)

    _, _, why = rc.decide(CFG, sysfs, probe=lambda i: (None, None, "Read Local Version returned status 2"))
    assert "returned status 2" in why, "the probe's own reason reaches the log"
    assert "UNKNOWN" in why and "not Nordic" not in why
    whys.add(why)

    assert len(whys) == 8, "eight distinct ways to be unable, eight distinct lines"


def test_a_CAPABLE_box_returns_the_index_and_the_configured_devices(tmp_path):
    sysfs = _sysfs(tmp_path, {"hci0": "AA:BB:CC:DD:EE:FF", "hci1": "AA:BB:CC:DD:E0:33"})
    index, devices, why = rc.decide(CFG, sysfs, probe=lambda i: (rc.NORDIC_COMPANY_ID, 0, None))
    assert (index, devices, why) == (1, {H10: None}, None), (
        "the address maps to its DECLARED vendor, and this fixture declares none"
    )


def test_radio_clock_adapter_OVERRIDES_the_capture_adapter(tmp_path):
    """The radio clock may live on a different dongle from the one the daemon bonds through — the
    Holyiot is a timing part, the Sena is the permanent fixture. `radio_clock.adapter` wins."""
    sysfs = _sysfs(tmp_path, {"hci0": "AA:BB:CC:DD:EE:FF", "hci1": "AA:BB:CC:DD:E0:33"})
    cfg = dict(CFG, radio_clock={"enabled": True, "adapter": "AA:BB:CC:DD:EE:FF"})
    assert rc.decide(cfg, sysfs, probe=lambda i: (rc.NORDIC_COMPANY_ID, 0, None))[0] == 0


# ─── main: exit 0 and write nothing, however this box cannot ─────────────────────────────────────


def _cfg_file(tmp_path, mapping):
    import json

    p = tmp_path / "config.yaml"
    p.write_text(json.dumps(mapping), encoding="utf-8")  # JSON is valid YAML
    return str(p)


def test_main_exits_0_and_writes_NOTHING_on_every_way_this_box_cannot(tmp_path, caplog):
    """🔴 A non-Nordic controller is the COMMON case, not a fault. A unit that went `failed` for it
    would put a permanent red in `systemctl --failed` on most boxes, for a capability they never had —
    and the operator would learn to ignore the one place a real fault shows up."""
    sysfs = _sysfs(tmp_path, {"hci1": "AA:BB:CC:DD:E0:33"})
    cfg = _cfg_file(tmp_path, dict(CFG, root=str(tmp_path / "srv")))
    with caplog.at_level("INFO"):
        assert rc.main(["--config", cfg], sysfs, probe=lambda i: (10, 0, None)) == 0
    assert "not Nordic" in caplog.text
    assert not (tmp_path / "srv").exists(), "absence is the absence of a FILE"


def test_main_survives_an_unreadable_or_malformed_config(tmp_path, caplog):
    """The collector must never be the reason a box fails to boot its other units."""
    sysfs = _sysfs(tmp_path, {"hci1": "AA:BB:CC:DD:E0:33"})
    with caplog.at_level("INFO"):
        assert rc.main(["--config", str(tmp_path / "nope.yaml")], sysfs) == 0
        assert "cannot read" in caplog.text
        empty = tmp_path / "empty.yaml"
        empty.write_text("", encoding="utf-8")
        caplog.clear()
        assert rc.main(["--config", str(empty)], sysfs) == 0
        assert "not a YAML mapping" in caplog.text


def test_main_runs_the_collector_and_reports_its_telemetry(tmp_path, caplog):
    sysfs = _sysfs(tmp_path, {"hci1": "AA:BB:CC:DD:E0:33"})
    root = tmp_path / "srv"
    cfg = _cfg_file(tmp_path, dict(CFG, root=str(root)))
    stream = _stream(anchors=((10, 1_000_000), (11, 1_050_000), (15, 1_100_000)), acls=((1_051_300_000,),))
    with caplog.at_level("INFO"):
        assert rc.main(["--config", cfg], sysfs, probe=lambda i: (rc.NORDIC_COMPANY_ID, 0, None), packets=stream) == 0
    assert "1 row(s)" in caplog.text and H10 in caplog.text
    assert "3 anchor(s) missed" in caplog.text, "reported as telemetry, never interpolated"
    assert "answered after" not in caplog.text, "an adapter that answered the first probe recovered from nothing"
    written = list((root / "captures").rglob("*_RADIOCLOCK.csv"))
    assert len(written) == 1, "one sidecar, beside the night"
    body = written[0].read_text(encoding="utf-8").splitlines()
    assert body[0] == rc.SIDECAR_HEADER.rstrip("\n") and len(body) == 2


def test_main_with_a_capable_box_but_NO_TRAFFIC_still_writes_no_file(tmp_path, caplog):
    """A capable controller that saw nothing of ours is not the same as a night we recorded. No rows,
    no file — the per-device form of the same rule."""
    sysfs = _sysfs(tmp_path, {"hci1": "AA:BB:CC:DD:E0:33"})
    root = tmp_path / "srv"
    cfg = _cfg_file(tmp_path, dict(CFG, root=str(root)))
    with caplog.at_level("INFO"):
        assert rc.main(["--config", cfg], sysfs, probe=lambda i: (rc.NORDIC_COMPANY_ID, 0, None), packets=[]) == 0
    assert "0 row(s)" in caplog.text and "no device" in caplog.text
    assert "0 civil frame(s) anchored (newest offset none)" in caplog.text, (
        "a run with no file has no frame, and `none` is not `+0` (K4 F4)"
    )
    assert not root.exists()


def test_an_HCI_command_packet_is_built_the_way_a_raw_socket_wants_it():
    """Type byte, opcode little-endian, parameter LENGTH, then the parameters. Pinned as a
    known-answer because the send path itself cannot be tested off the box, and a wrong length byte
    here is a command the controller silently ignores — which presents as the NO REPLY outcome and
    sends the reader looking at the radio instead of at this line."""
    assert rc._command(rc.HCI_OPCODE_READ_LOCAL_VERSION) == b"\x01\x01\x10\x00"
    assert rc._command(rc.VS_OPCODE_CONN_ANCHOR_POINT_REPORT, b"\x01") == b"\x01\x1f\xfd\x01\x01"
    assert rc._command(0x0C03) == b"\x01\x03\x0c\x00", "HCI Reset, as a second witness on byte order"


def test_the_HCI_FILTER_struct_is_SIXTEEN_bytes_because_the_kernel_says_so():
    """⚠️ `struct hci_filter` is 14 bytes of fields padded to 16, and the box kernel returns EINVAL for
    a 14-byte setsockopt — measured on vigil 2026-09-07. Pinned because the failure is an errno from a
    socket call that reads like a permissions problem and is not."""
    assert len(rc._HCI_FILTER_EVENTS) == 16
    import struct as _s

    type_mask, ev_lo, ev_hi, opcode = _s.unpack("<IIIH2x", rc._HCI_FILTER_EVENTS)
    assert type_mask == 1 << rc.HCI_EVENT_PKT, "events only — we send commands, we read events"
    assert (ev_lo, ev_hi, opcode) == (0xFFFFFFFF, 0xFFFFFFFF, 0)


# ── the gaps the mutation audit found ────────────────────────────────────────────────────────────


def test_a_DISCONNECT_for_a_handle_we_never_saw_CONNECT_is_survivable():
    """🔴 Not hypothetical — it is the normal case on startup. The collector attaches to a monitor
    stream that is already running, so the first thing it may ever see for a live link is that link
    ENDING. Every drop here is a `.pop(key, None)`; without the default each of the three would raise
    KeyError and take the collector down on a packet that means "nothing to do"."""
    c = _collector()
    for _ in range(2):  # twice: the second proves the first left no residue
        c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _disconnect(0x0055)), host_ns=1)
    assert len(c.handles) == 0 and c.rows == 0
    m = rc.HandleMap()
    m.apply(rc.parse_hci_event(_disconnect(0x0077)))
    assert m.address(0x77) is None
    # …and a disconnect for an unknown handle must not disturb a DIFFERENT live one.
    c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _le_conn_complete(0x0040, H10)), host_ns=2)
    c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _disconnect(0x0099)), host_ns=3)
    assert c.handles.address(0x40) == H10


def test_the_row_and_writer_counters_COUNT_rather_than_latch():
    """`+= 1` mutated to `= 1` is invisible until something produces a second row — and every count in
    this module is reported as telemetry, so a latched 1 would understate a whole night."""
    c = _collector()
    c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _le_conn_complete(0x0040, H10)), host_ns=1)
    for i in range(3):
        c.feed(*_mon(rc.MONITOR_OPCODE_ACL_RX, _pmd_acl(0x0040, 0x00, 100 + i)), host_ns=10 + i)
    assert c.rows == 3


def test_the_writer_counts_every_row_it_writes(tmp_path):
    w = rc.SidecarWriter(str(tmp_path / "s.csv"))
    for i in range(4):
        w.write(rc.format_row("t", H10, 0, i, 64, 1, 2, 3, 4, rc.DEVICE_CLOCK_PMD))
    assert w.rows == 4
    w.close()


def test_every_column_lands_in_its_OWN_position_when_all_are_present():
    """The earlier row test carried several `None`s, so a cell replaced by `None` was indistinguishable
    from the real thing. With every field populated and distinct, a swapped or dropped column shows."""
    row = (
        rc.format_row("2026-09-08T03:00:00.000", H10, 7, 819_000_000_000_000, 0x40, 4242, 1_050_000, 111, 222, "pmd", 3)
        .rstrip("\n")
        .split(";")
    )
    assert row == [
        "2026-09-08T03:00:00.000",
        H10,
        "7",
        "819000000000000",
        "64",
        "4242",
        "1050000",
        "111",
        "222",
        "pmd",
        "3",
    ]
    header = rc.SIDECAR_HEADER.rstrip("\n").split(";")
    assert len(row) == len(header)
    assert header[5] == "event_counter" and row[5] == "4242"
    assert header[6] == "anchor_us" and row[6] == "1050000"
    assert header[10] == "anchor_epoch" and row[10] == "3"


def test_the_monitor_socket_is_opened_with_the_BLUETOOTH_family_and_HCI_protocol():
    """A socket opened with the wrong family or protocol still constructs under a stub and then reads
    nothing on the box. The arguments are the contract, so they are asserted rather than assumed."""
    seen = {}

    class _Recording(_FakeSocketModule):
        def socket(self, family, kind, proto):
            seen.update(family=family, kind=kind, proto=proto)
            return super().socket(family, kind, proto)

    mod = _Recording()
    rc.open_monitor_socket(socket_module=mod)
    assert seen == {"family": mod.AF_BLUETOOTH, "kind": mod.SOCK_RAW, "proto": mod.BTPROTO_HCI}


def test_the_offset_window_drops_the_OLDEST_sample_not_the_second_oldest():
    """Trimming the wrong end keeps the oldest sample forever, so the window stops being a window and
    the median never forgets the start of the night."""
    t = rc.OffsetTracker(window=3)
    for d in (10.0, 20.0, 30.0, 40.0, 50.0):
        t.add(1000 + d, 1000)
    assert t.n == 3
    assert t.offset == 40.0, "the surviving window is the LAST three (30, 40, 50)"


def test_the_anchor_series_drops_the_OLDEST_anchor_not_the_second():
    c = _collector()
    c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _le_conn_complete(0x0040, H10)), host_ns=1)
    for counter in range(rc.ANCHOR_WINDOW + 3):
        c.feed(
            *_mon(rc.MONITOR_OPCODE_EVENT, _anchor_event(0x0040, counter, 1000 + counter)),
            host_ns=(1000 + counter) * 1000,
        )
    kept = c._anchors[0x40]
    assert len(kept) == rc.ANCHOR_WINDOW
    assert kept[0][0] == 3, "the first three anchors were dropped, oldest first"
    assert kept[-1][0] == rc.ANCHOR_WINDOW + 2


def test_the_median_of_an_EVEN_sample_averages_the_two_MIDDLE_values():
    """An even-length window takes the mean of the pair either side of centre. Reaching for the wrong
    pair is invisible on a symmetric sample, so the values here are deliberately asymmetric."""
    assert rc._median([1.0, 2.0, 10.0, 100.0]) == 6.0
    assert rc._median([1.0, 2.0, 3.0]) == 2.0
    assert rc._median([5.0]) == 5.0
    assert rc._median([1.0, 2.0]) == 1.5


def test_the_nearest_anchor_is_chosen_by_TIME_even_after_the_counter_WRAPS():
    """🔴 The reason `max(...)` carries an explicit `key`. Without it, tuples compare `event_counter`
    FIRST — which tracks time only while the counter is monotonic. It is a u16 that wraps at 0xFFFF,
    and at a 50 ms connection interval that is roughly once an hour, several times a night. Across a
    wrap the highest counter is the OLDEST anchor, so a keyless `max` would attribute every packet
    after a wrap to an event from before it, silently and with a plausible-looking result."""
    wrapped = [(0xFFFE, 1_000_000), (0xFFFF, 1_050_000), (0x0000, 1_100_000), (0x0001, 1_150_000)]
    assert rc.associate(1_160_000 + 200.0, wrapped, 200.0, 5.0) == (0x0001, 1_150_000)
    assert rc.associate(1_110_000 + 200.0, wrapped, 200.0, 5.0) == (0x0000, 1_100_000)
    # Keyed on the counter instead, both of these would answer (0xFFFF, 1_050_000).


def test_a_configured_device_with_NO_address_is_dropped_not_carried_as_None(tmp_path):
    """BLE identity is the address. A device entry without one cannot be matched against anything, and
    carrying it through as `None` would put a null in the set every ACL packet is checked against."""
    sysfs = _sysfs(tmp_path, {"hci1": "AA:BB:CC:DD:E0:33"})
    cfg = dict(CFG, devices=[{"name": "no address here"}, {"address": H10}, {"address": ""}])
    index, devices, why = rc.decide(cfg, sysfs, probe=lambda i: (rc.NORDIC_COMPANY_ID, 0, None))
    assert devices == {H10: None} and why is None
    only_nameless = dict(CFG, devices=[{"name": "x"}])
    assert rc.decide(only_nameless, sysfs, probe=lambda i: (rc.NORDIC_COMPANY_ID, 0, None))[2] is not None, (
        "a config with no usable address records nothing and says so"
    )


def test_the_offset_window_keeps_the_LAST_n_samples_and_the_choice_is_observable():
    """Chosen so trimming the wrong end changes the answer: with these values `del [0]` and `del [1]`
    leave different windows AND different medians, which a symmetric fixture cannot show."""
    t = rc.OffsetTracker(window=3)
    for d in (100.0, 50.0, 1.0, 2.0, 3.0):
        t.add(1000 + d, 1000)
    assert t.n == 3
    assert t.offset == 2.0, "the window is (1, 2, 3); dropping the second-oldest would leave (100,2,3)"


def test_the_probe_is_asked_about_the_RESOLVED_index_and_its_error_reaches_the_verdict(tmp_path):
    """Two arguments that are easy to drop and invisible when dropped: the adapter index the probe is
    asked about, and the error it hands back."""
    sysfs = _sysfs(tmp_path, {"hci0": "AA:BB:CC:DD:EE:FF", "hci1": "AA:BB:CC:DD:E0:33"})
    asked = []

    def _probe(index):
        asked.append(index)
        return rc.NORDIC_COMPANY_ID, None, "the socket said no"

    _, _, why = rc.decide(CFG, sysfs, probe=_probe)
    assert asked == [1], "the probe is asked about the adapter we resolved, not index 0"
    assert "the socket said no" in why, "the probe's own error reaches the operator's line"


def test_the_config_path_DEFAULTS_when_no_argument_is_given(tmp_path, caplog, monkeypatch):
    """The unit passes --config explicitly, so a broken default is invisible there and only bites the
    operator running it by hand in the capture-host directory.

    ⚠️ Run from an EMPTY directory (residue 2026-09-15-radioclock-test-reads-operator-config). The
    default is relative to the CWD, and pytest's CWD is `capture-host/`, which on a box or a dev machine
    carries a real, gitignored `config.yaml`. With `radio_clock.enabled: false` there, `main` returned
    before ever naming the path and this failed — while CI, whose fresh clone has no such file, stayed
    green. A test whose verdict depends on an operator file the repo does not track is not a test of
    the code. From an empty directory the default resolves to nothing, `main` says which file it could
    not read, and the assertion means the same thing on every machine."""
    monkeypatch.chdir(tmp_path)
    assert not (tmp_path / "config.yaml").exists()
    sysfs = _sysfs(tmp_path, {"hci1": "AA:BB:CC:DD:E0:33"})
    with caplog.at_level("INFO"):
        assert rc.main([], sysfs) == 0
    assert "cannot read config.yaml" in caplog.text, "the default names the file it looked for"


def test_a_RECONNECT_on_the_same_handle_starts_the_anchor_counter_afresh():
    """The per-connection counter is dropped with its handle on disconnect. Keeping it would compare
    the new connection's first counter against the old connection's last and charge the difference to
    `missed_anchors` — inventing thousands of missed anchors out of a reconnect."""
    c = _collector()
    c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _le_conn_complete(0x0040, H10)), host_ns=1)
    c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _anchor_event(0x0040, 60000, 1_000_000)), host_ns=2)
    assert c.missed_anchors == 0
    c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _disconnect(0x0040)), host_ns=3)
    c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _le_conn_complete(0x0040, H10)), host_ns=4)
    c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _anchor_event(0x0040, 5, 2_000_000)), host_ns=5)
    assert c.missed_anchors == 0, "a reconnect is not 60000 missed anchors"


def test_the_host_stamp_is_converted_to_MICROSECONDS_exactly():
    """The anchor clock is microseconds and the monitor stamp is nanoseconds. A wrong divisor is a
    constant offset that no band would flag — it just quietly moves every association."""
    c = _collector()
    c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _le_conn_complete(0x0040, H10)), host_ns=1)
    for counter, us in ((10, 1_000_000), (11, 1_050_000), (12, 1_100_000)):
        c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _anchor_event(0x0040, counter, us)), host_ns=(us + 300) * 1000)
    assert c.offsets.offset == 300.0, "ns/1000 == us; any other divisor shifts this off 300"


# ── re-arming the enable, which does not survive a controller reset ───────────────────────────────


def _mon_index(opcode, index=ADAPTER):
    return opcode, index, b"", 1


def _reset_complete(status=0x00):
    params = bytes([1]) + struct.pack("<H", rc.HCI_OPCODE_RESET) + bytes([status])
    return bytes([rc.HCI_EVT_COMMAND_COMPLETE, len(params)]) + params


def test_an_adapter_coming_UP_needs_the_enable_re_sent():
    """🔴 `0xfd1f` is a RUNTIME command, not a build setting: any controller reset clears it, and a
    collector that sends it once at startup then stops receiving anchors SILENTLY — no error, no
    refusal, just an absence indistinguishable from a quiet night. Measured on three reflashed
    nRF52840s (Kestrel, 2026-09-11). New/Open Index also covers the case the startup probe structurally
    cannot: an adapter that appears AFTER we started."""
    for op in (rc.MONITOR_OPCODE_NEW_INDEX, rc.MONITOR_OPCODE_OPEN_INDEX):
        assert rc.rearm_needed(*_mon_index(op)[:3], ADAPTER) is True, op


def test_an_HCI_RESET_completing_needs_the_enable_re_sent():
    """BlueZ resets on power-cycle and on some suspend/resume paths; the controller returns with the
    flag cleared and nothing says so."""
    assert rc.rearm_needed(rc.MONITOR_OPCODE_EVENT, ADAPTER, _reset_complete(), ADAPTER) is True
    # A reset that FAILED still cleared nothing we can rely on — re-arming is the safe direction.
    assert rc.rearm_needed(rc.MONITOR_OPCODE_EVENT, ADAPTER, _reset_complete(0x0C), ADAPTER) is True


def test_re_arm_does_NOT_fire_on_another_adapter_or_on_ordinary_traffic():
    """The monitor channel carries every controller on the box. Re-arming on a neighbour's reset would
    send a vendor command to a radio we were never pointed at."""
    assert rc.rearm_needed(rc.MONITOR_OPCODE_NEW_INDEX, ADAPTER + 1, b"", ADAPTER) is False
    assert rc.rearm_needed(rc.MONITOR_OPCODE_EVENT, ADAPTER, _reset_complete(), ADAPTER + 1) is False
    assert rc.rearm_needed(rc.MONITOR_OPCODE_ACL_RX, ADAPTER, _pmd_acl(0x0040, 0, 5), ADAPTER) is False
    assert rc.rearm_needed(rc.MONITOR_OPCODE_EVENT, ADAPTER, _anchor_event(0x40, 1, 2), ADAPTER) is False
    other = bytes([rc.HCI_EVT_COMMAND_COMPLETE, 4, 1]) + struct.pack("<H", 0x1001) + b"\x00"
    assert rc.rearm_needed(rc.MONITOR_OPCODE_EVENT, ADAPTER, other, ADAPTER) is False


def test_re_arm_does_NOT_fire_when_the_adapter_is_GOING_AWAY():
    """Del/Close Index means there is nothing to arm. Re-arming into a disappearing controller is how
    a retry loop is born."""
    for op in (rc.MONITOR_OPCODE_DEL_INDEX, rc.MONITOR_OPCODE_CLOSE_INDEX):
        assert rc.rearm_needed(op, ADAPTER, b"", ADAPTER) is False, op


def test_run_CALLS_the_re_arm_and_counts_it(tmp_path):
    calls = []

    def open_writer(address, when):
        return rc.SidecarWriter(str(tmp_path / rc.sidecar_name("s", address)))

    stream = (
        [(rc.MONITOR_OPCODE_OPEN_INDEX, ADAPTER, b"", 1)]
        + _stream()
        + [(rc.MONITOR_OPCODE_EVENT, ADAPTER, _reset_complete(), 9)]
    )
    got = rc.run(stream, _collector(), open_writer, rearm=lambda: calls.append(1))
    assert got["rearmed"] == 2 and len(calls) == 2
    assert got["rows"] == 1, "the re-arm does not disturb the rows"


def test_run_without_a_re_arm_callback_is_unchanged(tmp_path):
    """Back-compat: the parameter is optional and its absence must not raise on an index packet."""

    def open_writer(address, when):
        return rc.SidecarWriter(str(tmp_path / rc.sidecar_name("s", address)))

    got = rc.run([(rc.MONITOR_OPCODE_OPEN_INDEX, ADAPTER, b"", 1)] + _stream(), _collector(), open_writer)
    assert got["rearmed"] == 0 and got["rows"] == 1


def test_main_re_arms_through_the_REAL_probe_and_reports_both_outcomes(tmp_path, caplog):
    """The re-arm must be as loud as the thing it repairs is quiet. A cleared flag is invisible, so a
    re-arm that FAILED cannot be — otherwise the fix reproduces the bug one level up."""
    sysfs = _sysfs(tmp_path, {"hci1": "AA:BB:CC:DD:E0:33"})
    root = tmp_path / "srv"
    cfg = _cfg_file(tmp_path, dict(CFG, root=str(root)))
    stream = [(rc.MONITOR_OPCODE_OPEN_INDEX, 1, b"", 1)] + _stream(acls=((1_051_300_000,),))

    # 1 · the adapter comes back and the enable takes
    with caplog.at_level("INFO"):
        assert (
            rc.main(
                ["--config", cfg],
                sysfs,
                probe=lambda i: (rc.NORDIC_COMPANY_ID, 0, None),
                packets=[(o, 1, p, t) for (o, _i, p, t) in stream],
            )
            == 0
        )
    assert "anchors re-enabled after an adapter reset" in caplog.text
    assert "1 re-arm(s)" in caplog.text

    # 2 · it comes back and the enable does NOT take — a warning, never silence
    caplog.clear()
    with caplog.at_level("INFO"):
        rc.main(
            ["--config", cfg],
            sysfs,
            probe=_flaky_probe(
                [(rc.NORDIC_COMPANY_ID, 0, None), (rc.NORDIC_COMPANY_ID, rc.HCI_STATUS_UNKNOWN_COMMAND, None)]
            ),
            packets=[(o, 1, p, t) for (o, _i, p, t) in stream],
        )
    assert "anchors NOT re-enabled" in caplog.text and "not this image" in caplog.text

    # 3 · the probe raises on the re-arm — still reported, still exit 0
    caplog.clear()
    with caplog.at_level("INFO"):
        rc.main(
            ["--config", cfg],
            sysfs,
            probe=_flaky_probe(
                [(rc.NORDIC_COMPANY_ID, 0, None), rc.RadioClockUnavailable("adapter vanished mid-re-arm")]
            ),
            packets=[(o, 1, p, t) for (o, _i, p, t) in stream],
        )
    assert "re-arm failed on the adapter that just came up" in caplog.text


def _rearm_run(tmp_path, events, answers):
    """Drive `run` over `(clock, packet)` events; returns the clock of each re-arm call and the telemetry."""
    sent, now = [], [0.0]

    def packets():
        for at, (opcode, index, payload) in events:
            now[0] = at
            yield opcode, index, payload, 1

    def rearm():
        sent.append(now[0])
        return answers[min(len(sent), len(answers)) - 1]

    got = rc.run(packets(), _collector(), lambda a: None, rearm=rearm, clock=lambda: now[0])
    return sent, got


OPEN_PKT = (rc.MONITOR_OPCODE_OPEN_INDEX, ADAPTER, b"")
NOISE_PKT = (rc.MONITOR_OPCODE_EVENT, ADAPTER + 1, b"")


def test_a_re_arm_that_could_not_be_SENT_is_retried(tmp_path):
    """The 2026-11-23 boot: the triggers arrived while the adapter was down, and nothing later qualified
    as one. Packets that are not triggers, on ANOTHER adapter even, must carry the retry."""
    events = [(0.0, OPEN_PKT), (0.249, NOISE_PKT), (0.25, NOISE_PKT), (0.7, NOISE_PKT), (0.75, NOISE_PKT)]
    events += [(99.0, NOISE_PKT)]
    sent, got = _rearm_run(tmp_path, events, [False, False, True])
    assert sent == [0.0, 0.25, 0.75], "waits 0.25 s, then 0.5 s, then stops at the first success"
    assert got["rearmed"] == 1 and got["rearm_retries"] == 2


def test_the_retry_schedule_is_the_stated_one_and_its_last_wait_repeats(tmp_path):
    assert rc.REARM_RETRY_S == (0.25, 0.5, 1.0, 2.0, 5.0, 15.0, 60.0)
    steps = [0.0]
    for wait in rc.REARM_RETRY_S + (60.0, 60.0):
        steps.append(steps[-1] + wait)
    events = [(0.0, OPEN_PKT)]
    for at in steps[1:]:
        events += [(at - 0.01, NOISE_PKT), (at, NOISE_PKT)]
    sent, got = _rearm_run(tmp_path, events, [False])
    assert sent == steps and got["rearm_retries"] == len(steps) - 1


def test_a_re_arm_that_settled_is_NOT_retried(tmp_path):
    for answer in (True, None):  # None: a caller that reports nothing keeps the old behaviour
        sent, got = _rearm_run(tmp_path, [(0.0, OPEN_PKT), (500.0, NOISE_PKT)], [answer])
        assert sent == [0.0] and got["rearm_retries"] == 0, answer


def test_a_pending_retry_ends_when_OUR_adapter_goes_away_and_only_then(tmp_path):
    """Re-arming into a disappearing controller is how a retry loop is born."""
    for op in (rc.MONITOR_OPCODE_DEL_INDEX, rc.MONITOR_OPCODE_CLOSE_INDEX):
        ours, theirs = (op, ADAPTER, b""), (op, ADAPTER + 1, b"")
        sent, _ = _rearm_run(tmp_path, [(0.0, OPEN_PKT), (9.0, ours), (99.0, NOISE_PKT)], [False])
        assert sent == [0.0], op
        sent, _ = _rearm_run(tmp_path, [(0.0, OPEN_PKT), (9.0, theirs)], [False, True])
        assert sent == [0.0, 9.0], op


def test_a_new_trigger_sends_at_once_and_restarts_the_schedule(tmp_path):
    events = [(0.0, OPEN_PKT), (0.25, NOISE_PKT), (0.3, OPEN_PKT), (0.55, NOISE_PKT)]
    sent, got = _rearm_run(tmp_path, events, [False, False, False, True])
    assert sent == [0.0, 0.25, 0.3, 0.55]
    assert got["rearmed"] == 2 and got["rearm_retries"] == 2


def test_main_retries_a_send_that_failed_and_not_a_refusal(tmp_path, caplog):
    """Through the REAL `_rearm`: only `RadioClockUnavailable` is worth a second send."""
    sysfs = _sysfs(tmp_path, {"hci1": OURS})
    cfg = _cfg_file(tmp_path, dict(CFG, root=str(tmp_path / "srv")))
    packets = [(rc.MONITOR_OPCODE_OPEN_INDEX, 1, b"", 1), (rc.MONITOR_OPCODE_EVENT, 5, b"", 2)]
    ok = (rc.NORDIC_COMPANY_ID, 0, None)
    refused = (rc.NORDIC_COMPANY_ID, rc.HCI_STATUS_UNKNOWN_COMMAND, None)
    down = rc.RadioClockUnavailable("cannot send on hci1: Network is down")
    for first, said, tail in (
        (down, "re-arm failed on the adapter", "1 re-arm(s), 1 retried"),
        (refused, "anchors NOT re-enabled", "1 re-arm(s), 0 retried"),
        (ok, "anchors re-enabled", "1 re-arm(s), 0 retried"),
    ):
        ticks = iter((0.0, 100.0))
        caplog.clear()
        with caplog.at_level("INFO"):
            rc.main(
                ["--config", cfg],
                sysfs,
                probe=_flaky_probe([ok, first, ok]),
                packets=packets,
                clock=lambda t=ticks: next(t),
            )
        assert said in caplog.text and tail in caplog.text, said
        assert ("anchors re-enabled after" in caplog.text) is (first is not refused)


def test_main_does_not_retry_into_an_absent_adapter(tmp_path, caplog):
    """The New Index that brings it back carries its address, so the next trigger is certain."""
    sysfs = _sysfs(tmp_path, {"hci1": OURS})
    cfg = _cfg_file(tmp_path, dict(CFG, root=str(tmp_path / "srv")))

    def packets():
        os.remove(os.path.join(sysfs, "hci1", "address"))
        yield rc.MONITOR_OPCODE_OPEN_INDEX, 1, b"", 1
        yield rc.MONITOR_OPCODE_EVENT, 5, b"", 2

    ticks = iter((0.0, 100.0))
    with caplog.at_level("INFO"):
        rc.main(
            ["--config", cfg],
            sysfs,
            probe=lambda i: (rc.NORDIC_COMPANY_ID, 0, None),
            packets=packets(),
            clock=lambda: next(ticks),
        )
    assert caplog.messages.count("radio clock: %s is not present after the reset — nothing to re-arm" % OURS) == 1
    assert "0 retried" in caplog.text


def test_main_describes_itself_and_logs_under_its_own_name(tmp_path, caplog, capsys):
    with pytest.raises(SystemExit):
        rc.main(["--help"])
    assert "Nordic connection-event anchors as a second clock" in capsys.readouterr().out
    cfg = _cfg_file(tmp_path, {"radio_clock": {"enabled": False}})
    with caplog.at_level("INFO"):
        rc.main(["--config", cfg])
    (record,) = caplog.records
    assert record.name == "radioclock"
    assert (record.msg, record.args) == ("%s", ("radio_clock.enabled is false — nothing to do",))


def test_main_names_the_config_it_cannot_use_and_why(tmp_path, caplog, monkeypatch):
    gone, empty = str(tmp_path / "gone.yaml"), tmp_path / "empty.yaml"
    empty.write_text("", encoding="utf-8")
    opened = []
    real_open = open

    def _open(path, *a, **kw):
        opened.append((path, kw.get("encoding")))
        return real_open(path, *a, **kw)

    monkeypatch.setattr("builtins.open", _open)
    with caplog.at_level("INFO"):
        assert rc.main(["--config", gone]) == 0
        assert rc.main(["--config", str(empty)]) == 0
    assert caplog.messages == [
        "radio clock unavailable: cannot read %s ([Errno 2] No such file or directory: '%s')" % (gone, gone),
        "radio clock unavailable: %s is empty or not a YAML mapping" % empty,
    ]
    assert [(p, e) for p, e in opened if p in (gone, str(empty))] == [(gone, "utf-8"), (str(empty), "utf-8")]


def test_main_reads_the_monitor_through_the_socket_module_it_was_given(tmp_path, monkeypatch, caplog):
    seen = []
    monkeypatch.setattr(rc, "open_monitor_socket", lambda mod: seen.append(mod) or "the socket")
    monkeypatch.setattr(rc, "read_monitor", lambda sock: seen.append(sock) or [])
    sysfs = _sysfs(tmp_path, {"hci1": OURS})
    cfg = _cfg_file(tmp_path, dict(CFG, root=str(tmp_path / "srv")))
    assert rc.main(["--config", cfg], sysfs, probe=_ok_probe, socket_module="the module") == 0
    assert seen == ["the module", "the socket"]


def test_main_re_arms_the_radio_clocks_OWN_adapter_over_the_suite_wide_one(tmp_path):
    other = "AA:BB:CC:DD:EE:01"
    sysfs = _sysfs(tmp_path, {"hci1": OURS, "hci2": other})
    cfg = _cfg_file(
        tmp_path,
        dict(CFG, adapter=other, radio_clock={"enabled": True, "adapter": OURS}, root=str(tmp_path / "srv")),
    )
    probed = []

    def _probe(index):
        probed.append(index)
        return _ok_probe(index)

    rc.main(["--config", cfg], sysfs, probe=_probe, packets=[(rc.MONITOR_OPCODE_OPEN_INDEX, 1, b"", 1)])
    assert probed == [1, 1]


def test_main_stamps_the_file_name_with_the_local_time_it_opened(tmp_path):
    sysfs = _sysfs(tmp_path, {"hci1": OURS})
    root = tmp_path / "srv"
    cfg = _cfg_file(tmp_path, dict(CFG, root=str(root)))
    rc.main(["--config", cfg], sysfs, probe=_ok_probe, packets=[(o, 1, p, t) for (o, _i, p, t) in _stream()])
    (made,) = root.rglob("*_RADIOCLOCK.csv")
    assert re.fullmatch(r"\d{8}T\d{6}_%s_RADIOCLOCK\.csv" % H10.replace(":", "-"), made.name)


def test_main_follows_a_moved_adapter_and_listens_on_its_NEW_index(tmp_path, caplog):
    sysfs = _sysfs(tmp_path, {"hci1": OURS})
    cfg = _cfg_file(tmp_path, dict(CFG, root=str(tmp_path / "srv")))

    def packets():
        os.rename(os.path.join(sysfs, "hci1"), os.path.join(sysfs, "hci3"))
        yield _new_index(OURS, index=3)
        yield rc.MONITOR_OPCODE_OPEN_INDEX, 3, b"", 2

    with caplog.at_level("INFO"):
        rc.main(["--config", cfg], sysfs, probe=_ok_probe, packets=packets())
    assert caplog.messages.count("radio clock: %s moved hci1 → hci3; following the address, not the index" % OURS) == 1
    assert "2 re-arm(s)" in caplog.text


def test_main_states_the_reason_a_re_arm_did_not_take(tmp_path, caplog):
    """Each line carries its own cause; a line without one sends the reader to the wrong fix."""
    cfg = _cfg_file(tmp_path, dict(CFG, root=str(tmp_path / "srv")))
    opened = [(rc.MONITOR_OPCODE_OPEN_INDEX, 1, b"", 1)]
    for answer, line in (
        (rc.RadioClockUnavailable("it is down"), "re-arm failed on the adapter that just came up: it is down"),
        (
            (rc.NORDIC_COMPANY_ID, None, "the version read failed"),
            "anchors NOT re-enabled after an adapter reset: " + rc.ENABLE_REFUSED % "the version read failed",
        ),
    ):
        caplog.clear()
        sysfs = _sysfs(tmp_path, {"hci1": OURS})
        with caplog.at_level("INFO"):
            rc.main(["--config", cfg], sysfs, probe=_flaky_probe([_ok_probe(1), answer]), packets=opened)
        assert "radio clock: " + line in caplog.messages


def _ok_probe(_index):
    return rc.NORDIC_COMPANY_ID, 0, None


def _flaky_probe(sequence):
    """A probe whose answer differs between the startup call and the re-arm — which is the whole
    situation: it worked once, and the question is what happens the second time."""
    calls = iter(sequence)

    def _probe(index):
        got = next(calls)
        if isinstance(got, Exception):
            raise got
        return got

    return _probe


def _new_index(address, index=ADAPTER, bus=1, kind=0):
    """A `hci_mon_new_index` payload: type, bus, bdaddr[6], name[8]."""
    return (
        rc.MONITOR_OPCODE_NEW_INDEX,
        index,
        bytes([kind, bus]) + _addr_bytes(address) + b"hci\x00\x00\x00\x00\x00",
        1,
    )


OURS = "AA:BB:CC:DD:E0:33"


def test_our_adapter_returning_under_a_DIFFERENT_index_still_re_arms():
    """🔴 `hciN` reorders across exactly the event we re-arm on — measured on three dongles across a
    reflash, and a unit is on record moving hci3 → hci0 the moment another dongle was pulled. Keyed on
    a remembered integer, our adapter coming back as a new number would be MISSED."""
    assert rc.rearm_needed(*_new_index(OURS, index=ADAPTER + 3)[:3], ADAPTER, OURS) is True
    assert rc.rearm_needed(*_new_index(OURS.lower(), index=99)[:3], ADAPTER, OURS) is True


def test_a_NEIGHBOUR_inheriting_our_old_index_does_NOT_re_arm():
    """The mirror image, and the worse half: a vendor command sent to a radio we were never pointed
    at. Same packet index we used to own, different device."""
    assert rc.rearm_needed(*_new_index(H10, index=ADAPTER)[:3], ADAPTER, OURS) is False


def test_without_a_configured_address_New_Index_falls_back_to_the_index():
    """Back-compat: a caller that never supplied an address keeps the old behaviour rather than
    silently never re-arming."""
    assert rc.rearm_needed(*_new_index(H10, index=ADAPTER)[:3], ADAPTER, None) is True
    assert rc.rearm_needed(*_new_index(H10, index=ADAPTER + 1)[:3], ADAPTER, None) is False


def test_a_TRUNCATED_new_index_payload_yields_no_address_rather_than_a_wrong_one():
    full = _new_index(OURS)[2]
    assert rc.parse_new_index(full) == OURS
    for cut in range(0, 8):
        assert rc.parse_new_index(full[:cut]) is None, cut
    # …and with no parseable address it falls back to the index rather than matching nothing.
    assert rc.rearm_needed(rc.MONITOR_OPCODE_NEW_INDEX, ADAPTER, b"\x00\x01", ADAPTER, OURS) is True


def test_main_FOLLOWS_the_address_when_the_index_moves(tmp_path, caplog):
    """End to end: the adapter comes back as a different `hciN`, and the re-arm must be sent to where
    the ADDRESS now is — not to the integer we started with."""
    sysfs = _sysfs(tmp_path, {"hci0": "AA:BB:CC:DD:EE:FF", "hci1": OURS})
    root = tmp_path / "srv"
    cfg = _cfg_file(tmp_path, dict(CFG, root=str(root)))
    probed = []

    def _probe(index):
        probed.append(index)
        return rc.NORDIC_COMPANY_ID, 0, None

    # The adapter announces itself as hci7; sysfs says the address now lives at hci1.
    stream = [_new_index(OURS, index=7)]
    with caplog.at_level("INFO"):
        assert rc.main(["--config", cfg], sysfs, probe=_probe, packets=stream) == 0
    assert probed == [1, 1], "startup resolved hci1, and the re-arm re-resolved to hci1 — not 7"
    assert "1 re-arm(s)" in caplog.text


def test_a_re_arm_when_the_adapter_is_GONE_says_so_and_sends_nothing(tmp_path, caplog):
    """Unplugged between the packet and the re-arm. Sending to whatever now holds that index is the
    exact mistake this re-resolution prevents."""
    sysfs = _sysfs(tmp_path, {"hci1": OURS})
    cfg = _cfg_file(tmp_path, dict(CFG, root=str(tmp_path / "srv")))
    probed = []

    def _probe(index):
        probed.append(index)
        return rc.NORDIC_COMPANY_ID, 0, None

    gone = tmp_path / "gone"
    gone.mkdir()
    empty = _sysfs(gone, {"hci1": "AA:BB:CC:DD:EE:FF"})
    calls = {"n": 0}
    real = rc.adapter_index

    def _flaky(addr, root=rc.SYSFS_BLUETOOTH):
        calls["n"] += 1
        return real(addr, sysfs if calls["n"] == 1 else empty)

    rc.adapter_index = _flaky
    try:
        with caplog.at_level("INFO"):
            rc.main(["--config", cfg], sysfs, probe=_probe, packets=[_new_index(OURS, index=1)])
    finally:
        rc.adapter_index = real
    assert probed == [1], "startup probed; the re-arm did NOT send to a vanished adapter"
    assert "is not present after the reset" in caplog.text


def test_when_the_address_MOVES_to_a_new_index_the_collector_follows_it(tmp_path, caplog):
    """🔴 The scenario the whole re-resolution exists for, and the one a same-index test cannot reach:
    the adapter comes back at a DIFFERENT `hciN`. The probe must go to where the address now is, the
    collector's filter must follow, and the move must be stated — an adapter silently changing index
    under us is how the next person loses an evening."""
    before = _sysfs(tmp_path, {"hci1": OURS})
    after_dir = tmp_path / "after"
    after_dir.mkdir()
    after = _sysfs(after_dir, {"hci0": "AA:BB:CC:DD:EE:FF", "hci5": OURS})
    cfg = _cfg_file(tmp_path, dict(CFG, root=str(tmp_path / "srv")))
    probed = []

    def _probe(index):
        probed.append(index)
        return rc.NORDIC_COMPANY_ID, 0, None

    calls = {"n": 0}
    real = rc.adapter_index

    def _moving(addr, root=rc.SYSFS_BLUETOOTH):
        calls["n"] += 1
        return real(addr, before if calls["n"] == 1 else after)

    rc.adapter_index = _moving
    try:
        with caplog.at_level("INFO"):
            rc.main(["--config", cfg], before, probe=_probe, packets=[_new_index(OURS, index=5)])
    finally:
        rc.adapter_index = real

    assert probed == [1, 5], "startup found hci1; the re-arm followed the address to hci5"
    assert "moved hci1 → hci5" in caplog.text
    assert "following the address, not the index" in caplog.text


# ── THE ONE LINE MUST REACH THE JOURNAL ─────────────────────────────────────────────────────────────
# Measured 2026-10-30: the entry point configured no handler, so every `log.info` fell to logging's
# last-resort handler at WARNING and was DROPPED — the unit's whole output was a silent exit 0. A bare
# `basicConfig` is only half a fix: systemd gives a service's whole stdout stream ONE priority, so
# `journalctl -u tepna-radioclock -p warning` would still come back clean on a box that logged
# warnings (`capture.py` measured that; VIGIL-COEXISTENCE-AND-RANGE §1).
#
# The prefix, the map and the installer are `journal_logging.py`, which `capture.py` imports too, and
# `tests/test_journal_priority.py` asserts their emitted BYTES once. What stays here is the half only
# this unit can state: its entry point calls that installer, and no `basicConfig` sits at a call site.
# Row `2026-10-30-the-journal-priority-formatter-is-duplicated-in-radioclock`.


def test_one_missing_socket_constant_is_enough_to_make_the_kernel_unreadable():
    """BOTH constants are needed, so EITHER one missing is unknown. A kernel with `AF_BLUETOOTH` and
    no `BTPROTO_HCI` is the half-built case, and reading `and` for `or` here would hand `None` to
    `socket()` as a protocol number."""

    class _HalfBare:
        AF_BLUETOOTH = 31
        SOCK_RAW = 3

    class _OtherHalf:
        BTPROTO_HCI = 1
        SOCK_RAW = 3

    assert rc.address_from_ioctl(0, socket_module=_HalfBare(), ioctl=_fake_ioctl(H10)) is None
    assert rc.address_from_ioctl(0, socket_module=_OtherHalf(), ioctl=_fake_ioctl(H10)) is None


def test_the_script_entry_installs_logging_rather_than_a_bare_basicConfig():
    """The guard this file needs is against someone putting `logging.basicConfig(...)` back at a call
    site: it would log, and the severity would stop being expressed. So no `basicConfig` anywhere in
    this module, and the script entry calls the shared installer.

    ⚠️ `module_source`, NEVER a raw read of `radioclock.py` — see `tests/_srcscan.py`. mutmut
    generates ONE module holding every mutant inline, so `count(...) == 1` reads 21 and mutmut reports
    "failed to collect stats": the whole module comes back unmeasurable while looking like a broken
    environment. Measured 2026-10-30 with a raw `read_text` here: every one of the 8 selected globs
    tested 0 mutants, 0 of 1221 were decided, and `mutate_diff` refused with `NOT_RUN` (exit 2).
    `test_mutation_hygiene.py` did not catch it, because the read named the module through
    `rc.__file__` rather than by filename — residue
    `2026-10-30-the-mutation-hygiene-scan-misses-a-read-through-a-module-alias`."""
    src = module_source("radioclock.py")
    assert src.count("logging.basicConfig(") == 0, "the only basicConfig lives in journal_logging.py"
    marker = 'if __name__ == "__main__":'
    call = "journal_logging.install_logging()"
    assert call in after_last(src, marker, where="radioclock.py")
    assert call not in until_anchor(src, marker, where="radioclock.py")


# ── THE KERNEL READ ─────────────────────────────────────────────────────────────────────────────────
# `socket_module` and `ioctl` are injectable so this is MEASURED, not excused. The first version of
# the reader carried `# pragma: no cover` and the diff-scoped mutation gate reported 51 mutants
# UNDECIDED in it — never observed by a test, which is not a pass.


class _FakeHciSock:
    def __init__(self, close_raises=False, fileno=7):
        self.closed = False
        self._close_raises = close_raises
        self._fileno = fileno

    def fileno(self):
        return self._fileno

    def close(self):
        self.closed = True
        if self._close_raises:
            raise OSError("closing a socket the kernel already took away")


class _FakeHciSocketModule:
    AF_BLUETOOTH = 31
    BTPROTO_HCI = 1
    SOCK_RAW = 3

    def __init__(self, sock=None, raises=False):
        self.sock = sock or _FakeHciSock()
        self.raises = raises
        self.calls = []

    def socket(self, family, kind, proto):
        self.calls.append((family, kind, proto))
        if self.raises:
            raise OSError("no bluetooth stack on this box")
        return self.sock


def _fake_ioctl(addr_text, seen=None):
    """An ioctl that fills the BD_ADDR field the way HCIGETDEVINFO does, and records its arguments."""

    def ioctl(fd, request, buf):
        if seen is not None:
            seen.append((fd, request, bytes(buf[:2]), len(buf)))
        off = rc._HCI_DEV_INFO_BDADDR
        buf[off : off + 6] = _addr_bytes(addr_text)
        return 0

    return ioctl


def test_the_kernel_read_asks_for_this_index_on_a_raw_hci_socket():
    seen = []
    mod = _FakeHciSocketModule()
    got = rc.address_from_ioctl(2, socket_module=mod, ioctl=_fake_ioctl(H10, seen))
    assert got == H10, "little-endian in the struct, colon form out"
    assert mod.calls == [(mod.AF_BLUETOOTH, mod.SOCK_RAW, mod.BTPROTO_HCI)]
    fd, request, head, size = seen[0]
    assert fd == 7
    assert request == rc.HCIGETDEVINFO
    assert head == struct.pack("<H", 2), "the index goes in the dev-info header, little-endian"
    assert size == rc._HCI_DEV_INFO_SIZE, "the buffer is oversized on purpose — a short one is EINVAL"
    assert mod.sock.closed, "the socket is closed whether or not the read answered"


def test_the_default_reader_is_the_real_kernel_ioctl():
    """With no `ioctl` injected the real `fcntl.ioctl` is what runs. Pointed at a closed descriptor it
    raises OSError, which is UNKNOWN — what this leg proves is that the default is wired at all, so
    the injection point cannot quietly become the only path that works."""
    r, w = os.pipe()  # a real descriptor, then closed: the ioctl answers EBADF, not a ValueError
    os.close(r)
    os.close(w)
    mod = _FakeHciSocketModule(sock=_FakeHciSock(fileno=r))
    assert rc.address_from_ioctl(0, socket_module=mod) is None
    assert mod.sock.closed


def test_the_kernel_read_is_unknown_when_the_controller_reports_zeros():
    mod = _FakeHciSocketModule()
    assert rc.address_from_ioctl(0, socket_module=mod, ioctl=_fake_ioctl("00:00:00:00:00:00")) is None


def test_a_box_with_no_bluetooth_stack_is_unknown_not_an_error():
    """`AF_BLUETOOTH` is absent on a kernel built without it, and a controller this box cannot be
    asked about is UNKNOWN — §0.3 treats unknown as unavailable."""

    class _Bare:
        pass

    assert rc.address_from_ioctl(0, socket_module=_Bare(), ioctl=_fake_ioctl(H10)) is None
    mod = _FakeHciSocketModule(raises=True)
    assert rc.address_from_ioctl(0, socket_module=mod, ioctl=_fake_ioctl(H10)) is None
    assert mod.calls, "the socket was attempted; the OSError is what made it unknown"


def test_an_ioctl_that_fails_is_unknown_and_still_closes_its_socket():
    def refuses(fd, request, buf):
        raise OSError("EINVAL")

    mod = _FakeHciSocketModule()
    assert rc.address_from_ioctl(0, socket_module=mod, ioctl=refuses) is None
    assert mod.sock.closed


def test_a_close_that_fails_does_not_lose_an_answer_the_kernel_already_gave():
    mod = _FakeHciSocketModule(sock=_FakeHciSock(close_raises=True))
    assert rc.address_from_ioctl(1, socket_module=mod, ioctl=_fake_ioctl(VERITY)) == VERITY


def test_only_six_octets_are_read_out_of_the_dev_info_buffer():
    """The real buffer is 300 bytes. A slice one byte wide reads a seventh octet out of the struct's
    next field and reports it as part of the identity."""
    assert rc.format_bdaddr(bytes(range(1, 7))) == "06:05:04:03:02:01"
    # SEVEN bytes is not six-plus-noise: the caller sliced the wrong field out of `hci_dev_info`, and
    # the first six of seven would read back as a plausible identity. Unknown, never a guess.
    assert rc.format_bdaddr(bytes(range(1, 8))) is None, "a seven-byte read is a wrong offset"


def test_the_real_tree_asks_the_kernel_and_a_fake_tree_does_not(tmp_path, monkeypatch):
    asked = []

    def spy(index, *a, **k):
        asked.append(index)
        return H10

    monkeypatch.setattr(rc, "address_from_ioctl", spy)
    sysfs = _sysfs(tmp_path, {"hci0": VERITY})
    assert rc.controller_address(0, sysfs) == VERITY
    assert asked == [], "a fake tree describes another box; this box's kernel must not answer for it"
    assert rc.controller_address(0) == H10
    assert asked == [0], "the real tree asks the kernel first"


def test_a_sysfs_address_is_normalised_to_upper_case(tmp_path):
    """Both readers answer the same comparison, so one of them returning lower case would report
    "wrong identity" about the controller that is right."""
    sysfs = _sysfs(tmp_path, {"hci0": H10.lower()})
    assert rc.address_from_sysfs(0, sysfs) == H10
    assert rc.adapter_index(H10, sysfs) == 0


def test_a_garbage_address_attribute_reads_as_unknown_rather_than_raising(tmp_path):
    """The read takes BYTES: decoding the attribute as text raises UnicodeDecodeError, which is not an
    OSError, so a corrupt `address` file would crash the collector instead of reading unknown."""
    root = tmp_path / "bt"
    root.mkdir()
    (root / "hci0").mkdir()
    (root / "hci0" / "address").write_bytes(b"\xff\xfegarbage\n")  # a NUL is ASCII and would survive
    assert rc.address_from_sysfs(0, str(root)) == "GARBAGE"
    assert rc.adapter_index(H10, str(root)) is None


# ─── whose clock is in `last_sensor_ns`, and what it says when there is none ──────────────────────
#
# 🔴 THE DEFECT THIS SECTION EXISTS FOR, as measured on the box 2026-11-01: the PMD frame layout was
# applied to EVERY configured device, so a ring that speaks a different protocol had its payload
# bytes written into the two columns a consumer keys on. 3 of 11 sidecars carried 64 invented `meas`
# keys over 614 832 rows, with `last_sensor_ns` reaching 1.844e19 ns — 2^64, 584 years. Row
# `2026-11-01-the-ring-sidecar-writes-payload-bytes-into-two-keyed-columns`.

RING = "FF:EE:DD:CC:BB:AA"  # synthetic: a non-PMD device's address, never a real one


def _att_notification(handle, value, att_handle=0x002B):
    """One ACL packet carrying an ATT Handle Value Notification with `value` — any bytes at all.
    `_pmd_acl` builds the PMD-shaped one; this builds the ones that are NOT that shape."""
    att = bytes([rc.ATT_HANDLE_VALUE_NOTIFICATION]) + struct.pack("<H", att_handle) + value
    l2cap = struct.pack("<HH", len(att), rc.L2CAP_CID_ATT) + att
    return struct.pack("<HH", (0x02 << 12) | handle, len(l2cap)) + l2cap


def _connected(c, handle, address):
    c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _le_conn_complete(handle, address)), host_ns=1)
    return c


def test_a_device_that_does_not_speak_PMD_gets_EMPTY_columns_and_a_NAMED_REASON():
    """🔴 The measured defect, in its measured shape. These are the ring's own payload bytes: byte 0
    masked to 6 bits became an invented stream key, and bytes 1..9 became a 584-year uptime. Neither
    is ours to read, and neither is written — but the row SURVIVES, because the radio arrival stamp
    and the anchor association on it are real measurements of this packet regardless of what the
    payload means. §∅: the output over absent input REPORTS the absence, and the reason is NAMED
    rather than borrowed."""
    c = _connected(_collector(devices=(RING,), vendor="Wellue"), 0x0040, RING)
    payload = bytes([0x4A]) + struct.pack("<Q", 18_440_000_000_000_000_000) + b"\x00" * 8
    row = c.feed(*_mon(rc.MONITOR_OPCODE_ACL_RX, _att_notification(0x0040, payload)), host_ns=77)
    address, meas, ns, handle, counter, anchor_us, vs_rx, acl_rx, device_clock, anchor_epoch = row
    assert (meas, ns) == (None, None), "the two keyed columns are EMPTY, not payload bytes"
    assert anchor_epoch == 1, "the link we watched it on is still a measurement of this packet"
    assert device_clock == rc.DEVICE_CLOCK_NOT_PMD == "none-not-pmd"
    assert (address, handle, acl_rx) == (RING, 0x40, 77), "the radio record is intact"
    line = rc.format_row("t", address, meas, ns, handle, counter, anchor_us, vs_rx, acl_rx, device_clock)
    assert "18440000000000000000" not in line and "74" not in line.split(";")[2]
    assert line.split(";")[2] == "" and line.split(";")[3] == "", "blank, and never a 0"
    assert c.no_device_clock == {"none-not-pmd": 1}


def test_an_O2RING_SIZED_run_of_those_rows_is_COUNTED_so_the_blank_column_is_a_decision():
    """A blank column that nothing counts is indistinguishable from a device that said nothing — the
    §4b shape, where silence reads as a pass. 614 832 rows went out keyed on invented values; the
    count is what makes the next run's blanks readable as the decision they are."""
    c = _connected(_collector(devices=(RING,), vendor="Wellue"), 0x0040, RING)
    for i in range(50):
        c.feed(*_mon(rc.MONITOR_OPCODE_ACL_RX, _att_notification(0x0040, bytes([i]) * 12)), host_ns=i)
    assert c.rows == 50 and c.no_device_clock == {"none-not-pmd": 50}
    assert c.not_a_pmd_frame == {}, "a non-PMD device is not a PMD speaker sending a bad frame"


def test_a_PPI_frame_carries_NO_STAMP_because_THE_VENDOR_DEFINES_NONE():
    """🔴 The same column, one layer over, and the opposite remedy. Polar's own documentation says a
    PPI stream's per-sample time "is either zero or it is missing", and its own parser reads it behind
    `if (frame.timeStamp != 0uL)`. Measured on the box: key 3 carried `last_sensor_ns = 0` in all
    11 709 of its rows across three sidecars — an IN-BAND ZERO standing in for absence, which §∅
    forbids at every layer. The stream key stays (it is real and useful); the stamp goes blank with a
    reason of its own, so "this stream has no clock by design" never reads as "this device has none"."""
    assert pmd.PPI in pmd.NO_SAMPLE_TIME_BY_DESIGN, "the vendor's rule, single-sourced in the decoder"
    c = _connected(_collector(), 0x0040, H10)
    row = c.feed(*_mon(rc.MONITOR_OPCODE_ACL_RX, _pmd_acl(0x0040, pmd.PPI, 0)), host_ns=5)
    assert row[1] == pmd.PPI and row[2] is None
    assert row[8] == rc.DEVICE_CLOCK_BY_DESIGN == "none-by-design"
    assert c.no_device_clock == {"none-by-design": 1}
    line = rc.format_row("t", *row[:8], row[8])
    assert line.split(";")[3] == "", "blank — the packet's 0 is the stream's shape, not a measurement"


def test_a_PPI_frame_stamped_NON_ZERO_is_STILL_refused_because_the_rule_is_the_VENDORS_not_the_VALUE():
    """§∅ forbids value-keyed detection, and this is where that bites: a firmware that puts something
    in the field does not thereby acquire a per-sample clock. The decision reads the vendor's rule
    about the STREAM, so it does not change when the bytes do."""
    c = _connected(_collector(), 0x0040, H10)
    row = c.feed(*_mon(rc.MONITOR_OPCODE_ACL_RX, _pmd_acl(0x0040, pmd.PPI, 819_000_000_000_000)), host_ns=5)
    assert row[2] is None and row[8] == rc.DEVICE_CLOCK_BY_DESIGN


def test_an_UNKNOWN_measurement_TYPE_from_a_PMD_SPEAKER_emits_NO_ROW_and_is_COUNTED():
    """⚠️ A LENGTH TEST CANNOT FIND THIS ONE. The same measurement found 6 rows under keys 20 and 22
    on two POLAR nights: the control point answers on its own attribute handle with a value longer
    than a PMD header, so every structural check passes and an invented stream key lands anyway. The
    type field is read against the vendor's own enum instead — 20 is not a measurement type Polar
    defines, so the frame is not a data frame and gets no row."""
    assert 20 not in pmd.MEAS_NAME and 22 not in pmd.MEAS_NAME
    c = _connected(_collector(), 0x0040, H10)
    assert c.feed(*_mon(rc.MONITOR_OPCODE_ACL_RX, _pmd_acl(0x0040, 20, 7_000_000_000)), host_ns=5) is None
    assert c.feed(*_mon(rc.MONITOR_OPCODE_ACL_RX, _pmd_acl(0x0040, 22, 11_400_000_000)), host_ns=6) is None
    assert c.rows == 0 and c.not_a_pmd_frame == {"unknown-meas": 2}
    assert c.no_device_clock == {}, "no row was written, so no row carries a reason"


def test_a_SHORT_notification_from_a_PMD_SPEAKER_is_COUNTED_as_well_as_DROPPED():
    """The contract this collector shipped with: a battery level or a control-point reply emits
    nothing, because a PMD speaker's data frames are already its radio record on that handle. What is
    new is that the drop is counted — a silent drop and a device that never spoke look identical."""
    c = _connected(_collector(), 0x0040, H10)
    assert c.feed(*_mon(rc.MONITOR_OPCODE_ACL_RX, _att_notification(0x0040, b"\x63")), host_ns=5) is None
    assert c.rows == 0 and c.not_a_pmd_frame == {"too-short": 1}


def test_the_SHORTEST_value_that_IS_a_PMD_HEADER_is_read_and_one_byte_less_is_not():
    """The guard's own bound, bitten from both sides. A PMD header is meas(1) + last_ns(8) +
    frame_type(1), so a value of exactly ten bytes carries a whole header and no samples: the stamp
    is the column this sidecar exists for, and the samples are the stream's business. Nine bytes
    carries no frame type and is not a header. A bound one off either way reads one of these two
    cases wrong, and nothing else in the suite stands on the boundary itself."""
    c = _connected(_collector(), 0x0040, H10)
    ten = bytes([pmd.ECG]) + struct.pack("<Q", 819_000_000_000_000) + b"\x00"
    row = c.feed(*_mon(rc.MONITOR_OPCODE_ACL_RX, _att_notification(0x0040, ten)), host_ns=5)
    assert row[1] == pmd.ECG and row[2] == 819_000_000_000_000 and row[8] == rc.DEVICE_CLOCK_PMD
    assert c.not_a_pmd_frame == {}, "a whole header is not a frame we cannot read"
    assert c.feed(*_mon(rc.MONITOR_OPCODE_ACL_RX, _att_notification(0x0040, ten[:9])), host_ns=6) is None
    assert c.not_a_pmd_frame == {"too-short": 1}


def test_an_ATT_notification_with_NO_VALUE_is_COUNTED_and_the_COUNT_ACCUMULATES():
    """Three bytes is a whole ATT notification: the opcode and the attribute handle, with no value.
    The structural parse is BLE's and it succeeds, so the PMD read is what must refuse. The count is
    the assertion because a refusal that forgets to count is indistinguishable from a device that
    never spoke — and the count is asserted at TWO, because a counter that overwrites rather than
    accumulates reads 1 forever and every single-frame test passes over it."""
    c = _connected(_collector(), 0x0040, H10)
    for host_ns in (5, 6):
        assert c.feed(*_mon(rc.MONITOR_OPCODE_ACL_RX, _att_notification(0x0040, b"")), host_ns=host_ns) is None
    assert c.rows == 0 and c.not_a_pmd_frame == {"too-short": 2}


def test_a_bare_SEQUENCE_of_devices_declares_no_vendor_and_so_FAILS_CLOSED():
    """The fail-closed direction, and the reason the collector takes a mapping. A caller that cannot
    say which protocol a device speaks must not have that device's payload read as a measurement —
    so an undeclared device yields the absence and its reason, never a decoded frame."""
    c = _connected(rc.Collector(ADAPTER, (H10,)), 0x0040, H10)
    row = c.feed(*_mon(rc.MONITOR_OPCODE_ACL_RX, _pmd_acl(0x0040, 0x00, 819_000_000_000_000)), host_ns=5)
    assert row[1] is None and row[2] is None and row[8] == rc.DEVICE_CLOCK_NOT_PMD
    assert c.pmd_devices == set() and c.devices == {H10}


def test_the_vendor_DECLARATION_is_matched_the_way_the_capture_daemon_matches_it():
    """`capture.py` reads `(dev.get("vendor") or "").strip().lower() == "polar"`; this is that, as a
    set, so a config written by a human still matches and an absent key still fails closed."""
    assert rc.speaks_pmd("Polar") and rc.speaks_pmd(" POLAR ") and rc.speaks_pmd("polar")
    assert not rc.speaks_pmd(None) and not rc.speaks_pmd("") and not rc.speaks_pmd("Wellue")
    assert not rc.speaks_pmd("polaroid"), "a prefix match would widen the set by accident"
    c = rc.Collector(ADAPTER, {H10: "polar", RING: "Wellue", VERITY: None})
    assert c.pmd_devices == {H10} and c.devices == {H10, RING, VERITY}


def test_decide_hands_the_DECLARED_VENDOR_THROUGH_with_each_address(tmp_path):
    """The declaration lives in `config.yaml` and nowhere else, so `decide` is the only place it can
    enter. An address with no vendor travels as None and fails closed downstream."""
    sysfs = _sysfs(tmp_path, {"hci1": "AA:BB:CC:DD:E0:33"})
    cfg = dict(CFG, devices=[{"address": H10, "vendor": "Polar"}, {"address": RING, "vendor": "Wellue"}, {"x": 1}])
    index, devices, why = rc.decide(cfg, sysfs, probe=lambda i: (rc.NORDIC_COMPANY_ID, 0, None))
    assert (index, why) == (1, None)
    assert devices == {H10: "Polar", RING: "Wellue"}
    assert rc.Collector(ADAPTER, devices).pmd_devices == {H10}


def test_the_run_REPORTS_the_absent_stamps_per_reason(tmp_path):
    """A resumed pre-change file cannot carry the reason column at all, so the run's own telemetry is
    where the reason is stated for those rows. It is reported per reason for the same purpose the
    column exists: two different absences must not read as one."""

    def open_writer(address, when):
        return rc.SidecarWriter(str(tmp_path / rc.sidecar_name("20260907T030000", address)))

    stream = [(rc.MONITOR_OPCODE_EVENT, ADAPTER, _le_conn_complete(0x0040, RING), 1)]
    stream += [(rc.MONITOR_OPCODE_ACL_RX, ADAPTER, _att_notification(0x0040, bytes([9]) * 12), 2)]
    got = rc.run(stream, _collector(devices=(RING,), vendor="Wellue"), open_writer)
    assert got["rows"] == 1 and got["no_device_clock"] == {"none-not-pmd": 1}
    assert got["not_a_pmd_frame"] == {}


def test_a_RESUMED_PRE_CHANGE_FILE_KEEPS_ITS_OWN_WIDTH_FOR_LIFE(tmp_path):
    """🔴 A MIXED-WIDTH FILE IS THE ONE OUTCOME THAT MUST NOT BE POSSIBLE. `writers.py`'s PMD arrival
    sidecar states the rule for exactly this situation, and the reason is that every consumer
    splitting on `;` would read the new column as part of an old one in half the rows. A night that
    was already being written when this change deployed keeps nine columns to its last row."""
    p = tmp_path / "s.csv"
    nine = ";".join(rc.SIDECAR_COLUMNS[:9]) + "\n"
    p.write_text(nine + "t;%s;0;5;64;11;1050000;;7\n" % H10, encoding="utf-8")
    w = rc.SidecarWriter(str(p))
    assert w._width == 9, "read from the FILE, not assumed from the module"
    w.write(rc.format_row("u", H10, 0, 6, 64, 12, 1_100_000, None, 8, rc.DEVICE_CLOCK_PMD))
    w.close()
    lines = p.read_text(encoding="utf-8").splitlines()
    assert all(line.count(";") == 8 for line in lines), "nine columns, header and every row"
    assert not lines[-1].endswith(";pmd"), "the tail column is dropped rather than appended blind"
    fresh_path = tmp_path / "fresh.csv"
    fresh = rc.SidecarWriter(str(fresh_path))
    assert fresh._width == 11, "and only a FRESH file gets the new columns"
    fresh.write(rc.format_row("v", H10, 0, 7, 64, 13, 1_150_000, None, 9, rc.DEVICE_CLOCK_PMD, 2))
    fresh.close()
    assert fresh_path.read_text(encoding="utf-8").splitlines()[-1].endswith(";pmd;2")


def test_an_EIGHT_column_file_keeps_EIGHT_columns_and_the_narrow_fallback_is_not_its_width(tmp_path):
    """The fallback width and the width of the file that prompted this change are both nine, so a
    nine-column file alone cannot tell a header READ from the fallback. An eight-column file can: it
    is the shape this sidecar carried before `acl_rx_ns`, and it separates the two."""
    p = tmp_path / "s.csv"
    p.write_text(";".join(rc.SIDECAR_COLUMNS[:8]) + "\nt;%s;0;5;64;11;1050000;\n" % H10, encoding="utf-8")
    w = rc.SidecarWriter(str(p))
    assert w._width == 8
    w.write(rc.format_row("u", H10, 0, 6, 64, 12, 1_100_000, None, 8, rc.DEVICE_CLOCK_PMD))
    w.close()
    assert all(line.count(";") == 7 for line in p.read_text(encoding="utf-8").splitlines())


def test_an_UNREADABLE_header_assumes_the_NARROW_shape_and_never_widens_it(tmp_path):
    """The branch cannot be reached by a file on disk, and an uncovered fallback that guesses WIDE
    would write a column nobody can place. `test_pmd_arrival_writer.py` pins the same branch the same
    way; the `mode == "r"` predicate is load-bearing — the torn-tail handler opens the same path
    `rb+`, outside the try, so a looser match would raise instead of exercising this."""
    import builtins
    from unittest import mock

    q = str(tmp_path / "s.csv")
    with open(q, "w", encoding="utf-8") as fh:
        fh.write(";".join(rc.SIDECAR_COLUMNS[:9]) + "\nt;%s;0;5;64;11;1050000;;7\n" % H10)
    real_open, seen = builtins.open, {"n": 0}

    def boom(path, mode="r", *a, **kw):
        if str(path) == q and mode == "r":
            seen["n"] += 1
            raise OSError(5, "Input/output error")
        return real_open(path, mode, *a, **kw)

    with mock.patch.object(builtins, "open", boom):
        w = rc.SidecarWriter(q)
        got = w._width
    assert seen["n"] == 1, "the header read must have been attempted, or this asserts nothing"
    assert got == 10
    w.close()


# ─── the civil frame: one run, one UTC offset ─────────────────────────────────────────────────────


def _in_zone(name):
    """Apply a zone to the PROCESS — `datetime.fromtimestamp` reads the C library's zone, so `TZ`
    alone changes nothing until `tzset()`. Restored on the way out, including when the body raises."""
    import contextlib
    import os as _os
    import time as _time

    @contextlib.contextmanager
    def ctx():
        before = _os.environ.get("TZ")
        _os.environ["TZ"] = name
        _time.tzset()
        try:
            yield
        finally:
            if before is None:
                _os.environ.pop("TZ", None)
            else:
                _os.environ["TZ"] = before
            _time.tzset()

    return ctx()


def test_a_FALL_BACK_NIGHT_does_not_rewind_the_sidecar_mid_file(tmp_path):
    """🔴 Residue 2026-11-04-one-sessions-sidecar-and-sample-stream-end-an-hour-apart.

    The box runs America/New_York. On 2026-11-01 the wall clock passes 01:00–02:00 twice, and a
    stamp rendered from the live zone writes `01:01` for an instant AFTER the file already wrote
    `01:59` — a 3600 s rewind inside one file, and an hour away from the sample stream of the same
    session, which `capture._now()` keeps counting in the session's original offset. The run's frame
    gives this process that discipline without touching `capture.py` (invariant 1)."""
    import datetime as _dt
    import zoneinfo

    with _in_zone("America/New_York"):
        seam_ns = (
            int(_dt.datetime(2026, 11, 1, 1, 0, 0, tzinfo=zoneinfo.ZoneInfo("America/New_York"), fold=1).timestamp())
            * 1_000_000_000
        )
        acls = ((seam_ns - 60_000_000_000,), (seam_ns + 60_000_000_000,))
        name = rc.sidecar_name("20261101T015000", H10)

        def open_writer(address, when):
            return rc.SidecarWriter(str(tmp_path / rc.sidecar_name("20261101T015000", address)))

        got = rc.run(_stream(acls=acls), _collector(), open_writer)
        stamps = [line.split(";")[0] for line in (tmp_path / name).read_text(encoding="utf-8").splitlines()[1:]]
        assert got["rows"] == 2
        assert stamps == ["2026-11-01T01:59:00.000", "2026-11-01T02:01:00.000"]
        assert stamps[0] < stamps[1], "a file that rewinds mid-night is the defect this closes"
        late = seam_ns + 60_000_000_000
        assert rc.phone_ts(late, localstamp.CivilFrame(late / 1e9)) == "2026-11-01T01:01:00.000", (
            "the plant: the same instant in a frame anchored AFTER the seam — which is what the live "
            "zone, and so the frame-less default this function used to carry, renders — reads an hour back"
        )
        assert got["civil_frame"] == {
            "anchor_epoch_s": (seam_ns - 60_000_000_000) / 1e9,
            # 0.0: `capture_zone()` reads `TEPNA_CAPTURE_TZ`, which the suite leaves unset, so this
            # frame followed the PROCESS zone (residue
            # 2026-12-02-localstamp-reads-the-fold-through-the-readers-zone).
            "zone_stated": 0.0,
            "offset_s": -14400.0,
            "shifted_rows": 1.0,
        }, (
            "the anchor is the FIRST row's instant, and the rest names the frame the file is IN "
            "and the rows the live zone disagreed with"
        )


def test_a_run_that_writes_NO_ROW_reports_NO_civil_frame(tmp_path):
    """A frame with no file is a claim about nothing — the same rule as the absent sidecar itself."""

    def open_writer(address, when):  # pragma: no cover — reaching it would mean a row was written
        raise AssertionError("no row, so no writer")

    got = rc.run(_stream(acls=()), _collector(), open_writer)
    assert got["rows"] == 0 and got["civil_frame"] is None
    assert got["frames_anchored"] == 0 and got["frames_shifted_rows"] == 0, "no file, no frame, no shift"


def _ny_ns(y, m, d, h, mi, fold=0):
    """A host-clock nanosecond stamp for a civil minute in America/New_York, fold and all."""
    import datetime as _dt
    import zoneinfo

    tz = zoneinfo.ZoneInfo("America/New_York")
    return int(_dt.datetime(y, m, d, h, mi, tzinfo=tz, fold=fold).timestamp()) * 1_000_000_000


def test_EACH_FILE_GETS_ITS_OWN_FRAME_so_a_run_that_OUTLIVES_a_transition_stays_civil(tmp_path):
    """🔴 Tern batch 44 K4 F1/F5/F6 (board #11266), HIGH. The frame was anchored once per RUN, and
    this service runs for DAYS. A run that opened before the 2026-11-01 fall-back rendered every
    LATER night in the pre-seam offset too, so each stamp read an hour ahead of the box's own wall
    clock until the unit was restarted — and the sidecar then joined no sample stream, because
    `capture._now()` re-anchors at every session. A zone that was reconfigured did the same thing
    for good (F5), and a resumed file could hold two frames (F6).

    One frame per FILE closes all three: a file keeps the frame anchored on its own first row for its
    whole life, and a file that closes takes its frame with it, so the next one anchors afresh."""
    opened = []

    def open_writer(address, when):
        opened.append(when)
        return rc.SidecarWriter(str(tmp_path / rc.sidecar_name(when.strftime("%Y%m%dT%H%M%S"), address)))

    with _in_zone("America/New_York"):
        before = _ny_ns(2026, 10, 31, 23, 0)  # EDT, −0400: the frame the old code kept for the run
        after = _ny_ns(2026, 11, 2, 12, 0)  # EST, −0500, two civil days later
        got = rc.run(_stream(acls=((before,), (after,))), _collector(), open_writer)
    assert got["rows"] == 2 and got["rolled"] == 1
    assert got["frames_anchored"] == 2, "one per FILE: the first row of each, never one per run"
    assert [w.strftime("%Y-%m-%dT%H:%M") for w in opened] == ["2026-10-31T23:00", "2026-11-02T12:00"], (
        "the second file anchors on its OWN first row; in the run's first frame it would read 13:00"
    )
    second = tmp_path / rc.sidecar_name("20261102T120000", H10)
    assert [line.split(";")[0] for line in second.read_text(encoding="utf-8").splitlines()[1:]] == [
        "2026-11-02T12:00:00.000"
    ], "the row is in the file's own frame, so it agrees with the box's wall clock on that night"
    assert got["civil_frame"]["offset_s"] == -18000.0, "the NEWEST file's frame, not the run's first"
    assert got["frames_shifted_rows"] == 0, (
        "no row was rendered against a frame the live zone disagreed with: each file re-anchored "
        "BEFORE the offset it would have disagreed with arrived"
    )


def test_NO_RETIRED_FRAME_TAKES_ITS_SHIFTED_ROWS_WITH_IT_when_its_file_closes(tmp_path):
    """A frame dies with its file, so the run-wide count has to be accumulated as each one retires.
    Three fall-back nights, each with one row written after its own seam: the first two frames retire
    holding one shifted row each, and the live third holds none. A count that only remembers the LAST
    retirement reads 1, and the operator then reads two of the three nights as untouched."""

    def open_writer(address, when):
        return rc.SidecarWriter(str(tmp_path / rc.sidecar_name(when.strftime("%Y%m%dT%H%M%S"), address)))

    with _in_zone("America/New_York"):
        acls = (
            (_ny_ns(2026, 11, 1, 1, 59),),  # file 1, frame EDT
            (_ny_ns(2026, 11, 1, 1, 1, fold=1),),  # past the seam, same civil date: written, and counted
            (_ny_ns(2027, 11, 7, 1, 59),),  # rolls: frame 1 retires with its 1
            (_ny_ns(2027, 11, 7, 1, 1, fold=1),),  # file 2 counts its own
            (_ny_ns(2028, 11, 5, 1, 59),),  # rolls: frame 2 retires with its 1
        )
        got = rc.run(_stream(acls=acls), _collector(), open_writer)
    assert got["rows"] == 5 and got["rolled"] == 2 and got["frames_anchored"] == 3
    assert got["frames_shifted_rows"] == 2, "one from each retired frame; the live third shifted nothing"
    assert got["civil_frame"]["shifted_rows"] == 0.0, (
        "the per-frame number is the NEWEST file's own, one level down — it is not the run's total"
    )


def test_the_FILE_NAME_and_its_NIGHT_FOLDER_come_from_the_FRAME_STAMP_not_from_a_second_clock_read(tmp_path):
    """🔴 Tern batch 44 K4 F3 (board #11266). `main`'s `open_writer` read `datetime.now()` twice —
    once for `night_dir`, once for the name stamp — while the ROWS came from the frame. Three reads of
    two clocks could disagree: across a second, across a midnight, and across a DST seam, where the
    folder and the name could both name a date no row in the file ever claims.

    The row's own stamp is the only clock read now, so this asserts the folder and the name against a
    row whose civil date is NOT today's. Under two live reads both would name the day the test ran."""
    sysfs = _sysfs(tmp_path, {"hci1": "AA:BB:CC:DD:E0:33"})
    root = tmp_path / "srv"
    cfg = _cfg_file(tmp_path, dict(CFG, root=str(root)))
    with _in_zone("America/New_York"):
        stream = _stream(acls=((_ny_ns(2026, 9, 7, 3, 14),),))
        assert rc.main(["--config", cfg], sysfs, probe=lambda i: (rc.NORDIC_COMPANY_ID, 0, None), packets=stream) == 0
    written = list((root / "captures").rglob("*_RADIOCLOCK.csv"))
    assert len(written) == 1, "one sidecar, beside the night"
    assert written[0].parent.name == "2026-09-07", "the night folder is the first row's civil date"
    assert written[0].name == rc.sidecar_name("20260907T031400", H10), "and so is the name, to the second"
    row = written[0].read_text(encoding="utf-8").splitlines()[1]
    assert row.startswith("2026-09-07T03:14:00"), "one stamp: the folder, the name and the row agree"


def test_the_SUMMARY_LINE_names_the_frame_and_the_rows_the_live_zone_disagreed_with(tmp_path, caplog):
    """🔴 Tern batch 44 K4 F4 (board #11266). `shifted_rows` reached the returned telemetry and no log
    line and no column, so the one fact an operator needs about a transition night — the stamps are
    deliberately an hour from the wall clock, and the file is RIGHT to hold them — was readable only
    by a caller that kept the dict. `main` discards the dict after one log line, so the line is where
    it has to be. A run with no row has no frame and says `none`, which is not `+0`."""
    sysfs = _sysfs(tmp_path, {"hci1": "AA:BB:CC:DD:E0:33"})
    root = tmp_path / "srv"
    cfg = _cfg_file(tmp_path, dict(CFG, root=str(root)))
    with _in_zone("America/New_York"):
        seam = _ny_ns(2026, 11, 1, 1, 0, fold=1)
        stream = _stream(acls=((seam - 60_000_000_000,), (seam + 60_000_000_000,)))
        with caplog.at_level("INFO"):
            assert (
                rc.main(["--config", cfg], sysfs, probe=lambda i: (rc.NORDIC_COMPANY_ID, 0, None), packets=stream) == 0
            )
    assert "1 civil frame(s) anchored (newest offset -14400s)" in caplog.text
    assert "1 row(s) rendered while the live zone disagreed with the file's frame" in caplog.text


def test_the_DEFAULT_ROOT_is_srv_tepna_EXACTLY_when_the_config_names_none(tmp_path, monkeypatch):
    """Diff-scoped survivors `radioclock.x_main__mutmut_66` and `_67` (#6655): every test that drove
    `main` set `root`, so the default literal `/srv/tepna` answered to nothing. A mutant that wrote
    `XX/srv/tepnaXX` or `/SRV/TEPNA` kept the suite green, and on the box the collector would write
    its whole night under a path no reader looks in.

    `night_dir` is the one consumer of that value, so this reads the value it receives. The default
    root is a REAL path on the capture host, which no test may create, so the recorder stands in."""
    import writers

    seen = []

    def fake_night_dir(root, when):
        seen.append(root)
        return str(tmp_path / "night")

    monkeypatch.setattr(writers, "night_dir", fake_night_dir)
    (tmp_path / "night").mkdir()
    sysfs = _sysfs(tmp_path, {"hci1": "AA:BB:CC:DD:E0:33"})
    cfg = _cfg_file(tmp_path, CFG)  # CFG carries no `root`
    stream = _stream(acls=((_ny_ns(2026, 9, 7, 3, 14),),))
    assert rc.main(["--config", cfg], sysfs, probe=lambda i: (rc.NORDIC_COMPANY_ID, 0, None), packets=stream) == 0
    assert seen == ["/srv/tepna"], "the default root, byte for byte: the box has no other one"


def test_the_SUMMARY_LINE_SEPARATES_TWO_DEVICES_with_a_comma_and_a_space(tmp_path, caplog):
    """Diff-scoped survivor `radioclock.x_main__mutmut_202` (#6655): every run in the suite held ONE
    device, and a one-element join never shows its separator. A mutant that joined on `XX, XX` kept
    the suite green, and the operator's one line per run would then name two devices as one token.

    Two devices on two handles, so `got["devices"]` holds two addresses. The `no device` arm of the
    same expression has its own case already."""
    sysfs = _sysfs(tmp_path, {"hci1": "AA:BB:CC:DD:E0:33"})
    root = tmp_path / "srv"
    cfg = _cfg_file(
        tmp_path,
        dict(CFG, root=str(root), devices=[{"address": H10, "name": "Polar H10"}, {"address": VERITY}]),
    )
    stream = [
        (rc.MONITOR_OPCODE_EVENT, ADAPTER, _le_conn_complete(0x0040, H10), 1),
        (rc.MONITOR_OPCODE_EVENT, ADAPTER, _le_conn_complete(0x0041, VERITY), 2),
        (rc.MONITOR_OPCODE_ACL_RX, ADAPTER, _pmd_acl(0x0040, 0x00, 819_000_000_000_000), _ny_ns(2026, 9, 7, 3, 14)),
        (rc.MONITOR_OPCODE_ACL_RX, ADAPTER, _pmd_acl(0x0041, 0x00, 819_000_000_000_001), _ny_ns(2026, 9, 7, 3, 15)),
    ]
    with _in_zone("America/New_York"), caplog.at_level("INFO"):
        assert rc.main(["--config", cfg], sysfs, probe=lambda i: (rc.NORDIC_COMPANY_ID, 0, None), packets=stream) == 0
    assert "2 row(s) for %s, " % ", ".join(sorted((H10, VERITY))) in caplog.text, (
        "two addresses, one comma and one space between them"
    )


def test_the_ROLL_CHECK_READS_THE_ROWS_OWN_SECOND_so_a_row_JUST_PAST_MIDNIGHT_opens_the_next_file(tmp_path):
    """Diff-scoped survivor `radioclock.x_run__mutmut_81` (#6655): the roll check divides the host
    nanoseconds by `1e9`, and a mutant divided by `1000000001.0`. On a 2026 stamp that reads about
    1.8 s early, which every earlier case tolerated because its rows sat whole minutes from midnight.
    A row inside that margin is the one that separates them: the night it belongs to decides which
    file holds it, and a 1.8 s error puts the first rows of a night in the previous night's file."""
    opened = []

    def open_writer(address, when):
        opened.append(when.strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3])
        return rc.SidecarWriter(str(tmp_path / rc.sidecar_name(when.strftime("%Y%m%dT%H%M%S"), address)))

    with _in_zone("America/New_York"):
        acls = ((_ny_ns(2026, 9, 7, 23, 59),), (_ny_ns(2026, 9, 8, 0, 0) + 500_000_000,))
        got = rc.run(_stream(acls=acls), _collector(), open_writer)
    assert got["rows"] == 2 and got["frames_anchored"] == 2
    assert got["rolled"] == 1, "0.5 s past midnight is the next night, so the file rolls"
    assert opened == ["2026-09-07T23:59:00.000", "2026-09-08T00:00:00.500"], (
        "the second file anchors on the row's own stamp, to the millisecond"
    )


def test_THE_RUN_TOTAL_ADDS_THE_LIVE_FRAMES_SHIFTED_ROWS_TO_THE_RETIRED_ONES(tmp_path):
    """Diff-scoped survivor `radioclock.x_run__mutmut_162` (#6655): the total is the retired count
    PLUS the open frames' own, and a mutant subtracted them. Every earlier case ended with a live
    frame that had shifted nothing, where both signs read the same number.

    This run ends with one retired shifted row and one live shifted row, so the sign decides: the
    sum reads 2 and the difference reads 0. An operator who reads 0 reads a transition night as
    untouched, which is the whole fact this telemetry carries."""

    def open_writer(address, when):
        return rc.SidecarWriter(str(tmp_path / rc.sidecar_name(when.strftime("%Y%m%dT%H%M%S"), address)))

    with _in_zone("America/New_York"):
        acls = (
            (_ny_ns(2026, 11, 1, 0, 30),),  # file 1, frame EDT
            (_ny_ns(2026, 11, 1, 1, 30, fold=1),),  # past the seam, same civil date: counted
            (_ny_ns(2026, 11, 2, 12, 0),),  # rolls: frame 1 retires holding its 1
            (_ny_ns(2027, 11, 7, 0, 30),),  # rolls: frame 2 retires holding 0
            (_ny_ns(2027, 11, 7, 1, 30, fold=1),),  # the LIVE frame counts its own
        )
        got = rc.run(_stream(acls=acls), _collector(), open_writer)
    assert got["rows"] == 5 and got["rolled"] == 2 and got["frames_anchored"] == 3
    assert got["civil_frame"]["shifted_rows"] == 1, "the live frame holds one of the two"
    assert got["frames_shifted_rows"] == 2, "1 retired + 1 live; a difference reads 0 and hides both"


def test_a_ROW_is_on_DISK_before_any_flush_so_a_working_sidecar_cannot_read_EMPTY(tmp_path):
    """🔴 A 0-BYTE SIDECAR MUST MEAN ONE THING. This module promises that absence is the absence of a
    file, and a 64 KiB buffer broke that promise from the other side: the writer opens on the first
    row, so the file EXISTS, while its rows sat in memory and a reader saw 0 bytes. One archived
    night holds exactly that file. The row is read back through a SECOND handle, with no `flush` and
    no `close` on the writer, because that is what a reader on the box has."""
    p = tmp_path / "s.csv"
    w = rc.SidecarWriter(str(p))
    assert w._fh.line_buffering is True, "the handle itself, not the comment, carries the promise"
    w.write(rc.format_row("t", H10, 0, 5, 64, 11, 1_050_000, None, 7, rc.DEVICE_CLOCK_PMD, 1))
    seen = p.read_text(encoding="utf-8").splitlines()
    assert seen[0] == rc.SIDECAR_HEADER.rstrip("\n"), "the header reached the disk at open"
    assert len(seen) == 2 and w.rows == 1, "and the row reached it when it was written"
    w.close()


def test_a_RESUMED_sidecar_also_reaches_the_disk_one_row_at_a_time(tmp_path):
    """The resume path opens in append mode through the same call, so it needs its own assertion: a
    night that reconnects mid-session is exactly when an unclean stop costs the most."""
    p = tmp_path / "s.csv"
    first = rc.SidecarWriter(str(p))
    first.write(rc.format_row("t", H10, 0, 5, 64, 11, 1_050_000, None, 7, rc.DEVICE_CLOCK_PMD, 1))
    first.close()
    again = rc.SidecarWriter(str(p))
    assert again._fh.line_buffering is True
    again.write(rc.format_row("u", H10, 0, 6, 64, 12, 1_100_000, None, 8, rc.DEVICE_CLOCK_PMD, 1))
    assert len(p.read_text(encoding="utf-8").splitlines()) == 3, "header plus both rows, before close"
    again.close()


def test_the_FLUSH_INTERVAL_is_no_longer_what_puts_a_row_on_disk(tmp_path):
    """`run` flushes every 64 rows, and at the measured 0.556 to 6.653 rows/s that is 10 s to 115 s of
    real rows held in memory. This drives a run with the interval set far beyond the stream, so a
    periodic flush cannot explain what the file holds, and watches the size after every write."""
    sizes = []

    class _Watch(rc.SidecarWriter):
        def write(self, line: str) -> None:
            super().write(line)
            sizes.append(os.path.getsize(self.path))

    def open_writer(address, when):
        return _Watch(str(tmp_path / rc.sidecar_name("20260907T030000", address)))

    stream = [(rc.MONITOR_OPCODE_EVENT, ADAPTER, _le_conn_complete(0x0040, RING), 1)]
    stream += [(rc.MONITOR_OPCODE_ACL_RX, ADAPTER, _att_notification(0x0040, bytes([9]) * 12), 2)]
    got = rc.run(stream, _collector(devices=(RING,), vendor="Wellue"), open_writer, flush_every=10_000)
    assert got["rows"] == 1, "one row, and the interval it was written under was never reached"
    assert sizes and all(size > 0 for size in sizes), "every row was on disk as it was written"


def test_EVERY_low_rate_sidecar_writer_in_this_tree_opens_LINE_BUFFERED():
    """The population is THREE writers that keep a low-rate telemetry sidecar beside a capture:
    `radioclock.SidecarWriter`, `as11_clock.ClockSidecar` and `cpap_shadow_runner`'s decision log.
    Two carried the idiom and its written reason, and this module was the third, which is how a
    working sidecar came to read as 0 bytes. Each one is asserted here, and no COUNT is: `_srcscan`
    states that a count over scanned source breaks under mutmut, while an `in` check survives it."""
    for name in ("radioclock.py", "as11_clock.py", "cpap_shadow_runner.py"):
        assert 'buffering=1, newline="\\n"' in module_source(name), name


def test_a_ONE_BYTE_file_that_ends_in_a_newline_is_a_RESUME_and_not_a_rewrite(tmp_path):
    """One byte is the smallest file the torn-tail check can look at, and it is where an off-by-one in
    either size bound shows itself. A `> 1` bound skips the check and re-headers a file that was
    whole, and a `seek(-2, 2)` walks off the front of it."""
    p = tmp_path / "s.csv"
    p.write_bytes(b"\n")
    w = rc.SidecarWriter(str(p))
    w.close()
    assert p.read_bytes() == b"\n", "a whole one-byte file is appended to, never re-headered"


def test_the_torn_tail_check_reads_the_LAST_byte_and_never_a_fixed_offset(tmp_path):
    """A fixed offset into the file answers a different question. This file's third byte IS a newline,
    so an absolute `seek(2)` reads one and calls the file whole, while the real last byte is a torn
    fragment that has to go."""
    p = tmp_path / "s.csv"
    p.write_bytes(b"ab\ncd")
    w = rc.SidecarWriter(str(p))
    w.close()
    assert p.read_bytes() == b"ab\n", "the fragment after the last newline is dropped"


def test_a_file_whose_ONLY_newline_is_its_FIRST_byte_keeps_that_byte(tmp_path):
    """`cut` is the index of the last newline, so `cut == 0` is a real file state and the only one
    that separates `cut >= 0` from `cut > 0`. Truncating to 0 there throws away a line the file had
    written whole, and the writer then re-headers a file it should have resumed."""
    p = tmp_path / "s.csv"
    p.write_bytes(b"\nxy")
    w = rc.SidecarWriter(str(p))
    w.close()
    assert p.read_bytes() == b"\n", "the first line survives and the fragment after it does not"


def _failed_disconnect(handle, status):
    params = bytes([status]) + struct.pack("<H", handle) + b"\x13"
    return bytes([rc.HCI_EVT_DISCONNECT_COMPLETE, len(params)]) + params


def test_a_FAILED_disconnection_keeps_the_live_handle():
    """API sweep, 2026-12-13, capture-host/radioclock.py:148. A non-zero status means the link is still
    up. Dropping its handle would discard every later notification on that link until a reconnect."""
    for status in (0x01, 0x0C):
        assert rc.parse_hci_event(_failed_disconnect(0x0040, status)) is None
    m = rc.HandleMap()
    m.apply(rc.parse_hci_event(_le_conn_complete(0x0040, H10)))
    m.apply(rc.parse_hci_event(_failed_disconnect(0x0040, 0x0C)))
    assert m.address(0x40) == H10 and len(m) == 1
    assert rc.parse_hci_event(_failed_disconnect(0x0040, 0x00)) == {"kind": "disconnect", "handle": 0x40}


def test_a_short_disconnection_event_is_None_whatever_its_status():
    for params in (b"\x00\x40", b"\x0c\x40", b""):
        ev = bytes([rc.HCI_EVT_DISCONNECT_COMPLETE, len(params)]) + params
        assert rc.parse_hci_event(ev) is None


def test_a_THREE_byte_disconnection_with_status_zero_still_names_its_link():
    """The guard needs the status and the two handle bytes, no more. The reason byte is never read,
    so a frame that stops after the handle still names the link that went down."""
    params = b"\x00" + struct.pack("<H", 0x0040)
    ev = bytes([rc.HCI_EVT_DISCONNECT_COMPLETE, len(params)]) + params
    assert rc.parse_hci_event(ev) == {"kind": "disconnect", "handle": 0x40}


# ── board #23203 RC1: a first start that meets an absent, down or silent adapter probes again ───────
def _oserror(code):
    """A `RadioClockUnavailable` raised from an OSError, as `probe_controller` raises it."""
    try:
        raise OSError(code, os.strerror(code))
    except OSError as exc:
        try:
            raise rc.RadioClockUnavailable("cannot send on hci1: %s" % exc) from exc
        except rc.RadioClockUnavailable as wrapped:
            return wrapped


def test_decide_marks_only_an_absent_down_or_silent_adapter_for_a_retry(tmp_path):
    import errno

    sysfs = _sysfs(tmp_path, {"hci1": OURS})
    for got, again in (
        (_oserror(errno.ENETDOWN), True),
        (_oserror(errno.ENODEV), True),
        (_oserror(errno.EHOSTDOWN), True),
        ((None, None, None), True),
        (_oserror(errno.EPERM), False),
        (_oserror(errno.EACCES), False),
        (rc.RadioClockUnavailable("this Python has no AF_BLUETOOTH support"), False),
        ((0x02, 0, None), False),
    ):
        _i, _d, why = rc.decide(CFG, sysfs, probe=_flaky_probe([got]))
        assert isinstance(why, rc.Retry) is again, (got, why)
    gone = "AA:BB:CC:DD:E0:10"
    _i, _d, why = rc.decide(dict(CFG, adapter=gone), sysfs, probe=_ok_probe)
    assert isinstance(why, rc.Retry) and why == "no controller with address %r is present" % gone


def test_main_probes_again_until_the_adapter_answers(tmp_path, caplog):
    """The adapter is down at boot, then silent twice, then up. Each change of reason logs one
    WARNING, a repeat logs nothing, and the waits follow `REARM_RETRY_S`."""
    import errno

    sysfs = _sysfs(tmp_path, {"hci1": OURS})
    cfg = _cfg_file(tmp_path, dict(CFG, root=str(tmp_path / "srv")))
    waits = []
    probe = _flaky_probe(
        [_oserror(errno.ENETDOWN), _oserror(errno.ENETDOWN), (None, None, None), (None, None, None), _ok_probe(1)]
    )
    with caplog.at_level("INFO"):
        assert rc.main(["--config", cfg], sysfs, probe=probe, packets=iter(()), sleep=waits.append) == 0
    assert waits == list(rc.REARM_RETRY_S[:4])
    warned = [r for r in caplog.records if r.levelname == "WARNING"]
    assert len(warned) == 2 and "Network is down" in warned[0].getMessage()
    assert "did not report a manufacturer" in warned[1].getMessage()
    assert "the adapter answered after 4 probe(s) that it did not" in caplog.text
    assert "row(s) for" in caplog.text


def test_main_keeps_the_last_wait_and_exits_0_on_a_reason_that_is_not_a_retry(tmp_path, caplog):
    import errno

    sysfs = _sysfs(tmp_path, {"hci1": OURS})
    cfg = _cfg_file(tmp_path, dict(CFG, root=str(tmp_path / "srv")))
    n = len(rc.REARM_RETRY_S) + 2
    waits = []
    probe = _flaky_probe([(None, None, None)] * n + [_oserror(errno.EPERM)])
    with caplog.at_level("INFO"):
        assert rc.main(["--config", cfg], sysfs, probe=probe, packets=iter(()), sleep=waits.append) == 0
    assert waits == list(rc.REARM_RETRY_S) + [rc.REARM_RETRY_S[-1]] * 2
    assert [r.levelname for r in caplog.records] == ["WARNING", "INFO"]
    assert "Operation not permitted" in caplog.records[-1].getMessage()
    assert not (tmp_path / "srv").exists()


def test_main_does_not_wait_on_a_permission_error(tmp_path, caplog):
    import errno

    sysfs = _sysfs(tmp_path, {"hci1": OURS})
    cfg = _cfg_file(tmp_path, dict(CFG, root=str(tmp_path / "srv")))
    waits = []
    with caplog.at_level("INFO"):
        rc.main(
            ["--config", cfg], sysfs, probe=_flaky_probe([_oserror(errno.EPERM)]), packets=iter(()), sleep=waits.append
        )
    assert waits == [] and [r.levelname for r in caplog.records] == ["INFO"]


# ── board #23203 RC2: a link of before keeps no anchor ────────────────────────────────────────────
def test_a_connect_on_a_used_handle_drops_the_anchors_of_the_old_link():
    c = _connected(_collector(), 0x40, H10)
    for k in range(5):
        c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _anchor_event(0x40, 100 + k, 1_000_000 + k * 50_000)), host_ns=10 + k)
    assert len(c._anchors[0x40]) == 5 and c._last_counter[0x40] == 104
    _connected(c, 0x40, H10)  # a controller reset that sent no Disconnect event
    assert 0x40 not in c._anchors and 0x40 not in c._last_counter
    c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _anchor_event(0x40, 7, 9_000_000)), host_ns=99)
    assert c.missed_anchors == 0, "the new link's counter starts again, and that is not a loss"


@pytest.mark.parametrize(
    "packet",
    [
        _mon(rc.MONITOR_OPCODE_EVENT, _reset_complete()),
        _mon_index(rc.MONITOR_OPCODE_NEW_INDEX)[:3],
        _mon_index(rc.MONITOR_OPCODE_DEL_INDEX)[:3],
        _mon_index(rc.MONITOR_OPCODE_OPEN_INDEX)[:3],
        _mon_index(rc.MONITOR_OPCODE_CLOSE_INDEX)[:3],
    ],
)
def test_a_reset_or_an_index_change_forgets_every_link(packet):
    c = _connected(_collector(devices=(H10, VERITY)), 0x40, H10)
    _connected(c, 0x41, VERITY)
    for k in range(3):
        c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _anchor_event(0x40, k, 1_000_000 + k * 50_000)), host_ns=10 + k)
        c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _anchor_event(0x41, k, 2_000_000 + k * 50_000)), host_ns=20 + k)
    assert c.offsets.n == 6 and len(c.handles) == 2
    c.feed(*packet, host_ns=50)
    assert c._anchors == {} and c._last_counter == {} and c.offsets.n == 0 and len(c.handles) == 0
    assert c.handles.address(0x40) is None


def test_another_adapters_reset_forgets_nothing():
    c = _connected(_collector(), 0x40, H10)
    c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _anchor_event(0x40, 1, 1_000_000)), host_ns=10)
    c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, _reset_complete(), index=ADAPTER + 1), host_ns=11)
    c.feed(*_mon_index(rc.MONITOR_OPCODE_DEL_INDEX, index=ADAPTER + 1)[:3], host_ns=12)
    c.feed(*_mon(rc.MONITOR_OPCODE_EVENT, b"\x3f\x00"), host_ns=13)  # an event that this module does not read
    assert len(c._anchors[0x40]) == 1 and c.handles.address(0x40) == H10
