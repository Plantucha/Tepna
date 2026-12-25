# tepna-capture — tests/test_ble_sniff.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# The two defects this module exists to prevent are BOTH tested here as decoys, because a parser
# that is merely "correct on good input" would not have caught either of them:
#
#   * `test_unreadable_file_is_loud_not_empty` — a file that cannot be read must not print like an
#     empty capture. That confusion cost an hour on 2026-09-04.
#   * `test_access_address_inside_the_payload_is_not_a_header` — the crude scan that reported 21
#     CONNECT_INDs where 4 existed matched the access address anywhere in the record. The decoy
#     packet here carries those bytes in its PAYLOAD and must not be parsed from them.

import json
import struct

import pytest

import ble_sniff

RESMED = "AA:BB:CC:DD:E0:29"
RESMED_WIRE = bytes.fromhex("29e0ddccbbaa")
PHONE_WIRE = bytes.fromhex("112233445566")
PHONE = "66:55:44:33:22:11"
AA = ble_sniff.ADV_ACCESS_ADDRESS


def _pcap(*payloads: bytes) -> bytes:
    out = bytearray(b"\xd4\xc3\xb2\xa1" + b"\x00" * 20)
    for p in payloads:
        out += struct.pack("<IIII", 0, 0, len(p), len(p)) + p
    return bytes(out)


def _adv(pdu: int, addr: bytes = RESMED_WIRE, *, prefix: bytes = b"\x01\x02") -> bytes:
    """A nordic pseudo-header, then the access address, a 2-byte PDU header, then AdvA."""
    return prefix + AA + bytes([pdu, 0x0C]) + addr


def _connect_ind(initiator: bytes, advertiser: bytes) -> bytes:
    return _adv(ble_sniff.CONNECT_IND, initiator + advertiser)


def test_mac_reverses_wire_order():
    assert ble_sniff.mac(RESMED_WIRE) == RESMED


def test_summarise_counts_advertising_and_names_the_advertiser():
    s = ble_sniff.summarise(_pcap(_adv(0x0), _adv(0x0), _adv(0x2)))
    assert s["total"] == 3
    assert s["adv_channel"] == 3
    assert s["data_channel"] == 0
    assert s["pdus"] == {0x0: 2, 0x2: 1}
    assert s["advertisers"] == {RESMED: 3}


def test_data_channel_is_a_good_crc_without_the_advertising_access_address():
    s = ble_sniff.summarise(_pcap(_adv(0x0), _nordic(b"\xde\xad\xbe\xef" * 4)))
    assert s["data_channel"] == 1
    assert s["adv_channel"] == 1


def test_access_address_inside_the_payload_is_not_a_header():
    """The 2026-09-04 over-count: a crude scan read a PDU type out of payload bytes.

    Here the access address appears ONCE, at the header position, and the payload also contains a
    byte that would read as CONNECT_IND if anything scanned for types instead of anchoring.
    """
    pkt = _adv(0x0) + bytes([ble_sniff.CONNECT_IND]) * 8
    s = ble_sniff.summarise(_pcap(pkt))
    assert s["pdus"] == {0x0: 1}
    assert s["connects"] == []


def test_connect_ind_records_initiator_and_advertiser():
    s = ble_sniff.summarise(_pcap(_connect_ind(PHONE_WIRE, RESMED_WIRE)), follow=RESMED)
    assert s["connects"] == [("66:55:44:33:22:11", RESMED)]
    assert s["follow_connects"] == 1


def test_connect_ind_is_not_counted_as_an_advertiser():
    s = ble_sniff.summarise(_pcap(_connect_ind(PHONE_WIRE, RESMED_WIRE)))
    assert s["advertisers"] == {}


def test_follow_is_case_insensitive_and_counts_that_device_only():
    s = ble_sniff.summarise(_pcap(_adv(0x0), _adv(0x0, PHONE_WIRE)), follow=RESMED.lower())
    assert s["follow"] == RESMED
    assert s["follow_adv_packets"] == 2 - 1


def test_no_follow_leaves_the_followed_counts_at_zero():
    s = ble_sniff.summarise(_pcap(_adv(0x0)))
    assert s["follow"] is None
    assert s["follow_adv_packets"] == 0
    assert s["follow_connects"] == 0


def test_a_packet_ending_at_the_access_address_has_no_pdu_to_read():
    """Nothing after the access address: counted as advertising, but no type is invented."""
    s = ble_sniff.summarise(_pcap(b"\x01\x02" + AA))
    assert s["adv_channel"] == 1
    assert s["pdus"] == {}


def test_a_single_header_octet_is_enough_to_read_the_pdu_type():
    """Only the type octet is read, so one octet suffices — the length octet is never used."""
    s = ble_sniff.summarise(_pcap(b"\x01\x02" + AA + bytes([ble_sniff.CONNECT_IND])))
    assert s["pdus"] == {ble_sniff.CONNECT_IND: 1}
    assert s["connects"] == []


def test_short_body_yields_no_address():
    s = ble_sniff.summarise(_pcap(_adv(0x0, b"\x01\x02")))
    assert s["pdus"] == {0x0: 1}
    assert s["advertisers"] == {}
    s2 = ble_sniff.summarise(_pcap(_adv(ble_sniff.CONNECT_IND, b"\x01\x02")))
    assert s2["connects"] == []


def test_file_shorter_than_the_global_header_is_refused():
    with pytest.raises(ble_sniff.SniffError, match="not a pcap"):
        list(ble_sniff.iter_packets(b"\x00" * 8))


def test_truncated_record_header_is_refused():
    with pytest.raises(ble_sniff.SniffError, match="truncated record header"):
        list(ble_sniff.iter_packets(_pcap(_adv(0x0)) + b"\x00" * 4))


def test_truncated_packet_is_refused_not_silently_dropped():
    data = bytearray(_pcap(_adv(0x0)))
    data[ble_sniff._PCAP_GLOBAL_HEADER_LEN + 8 : ble_sniff._PCAP_GLOBAL_HEADER_LEN + 12] = struct.pack("<I", 9999)
    with pytest.raises(ble_sniff.SniffError, match="truncated packet"):
        list(ble_sniff.iter_packets(bytes(data)))


def test_verdict_reports_gatt_when_a_data_channel_exists():
    r = ble_sniff.format_report(ble_sniff.summarise(_pcap(_nordic(b"\xde\xad" * 8))))
    assert "a connection WAS followed" in r


def test_verdict_explains_a_connect_that_was_not_followed():
    r = ble_sniff.format_report(ble_sniff.summarise(_pcap(_connect_ind(PHONE_WIRE, RESMED_WIRE)), follow=RESMED))
    assert "did not track it" in r


def test_verdict_explains_advertising_with_nothing_connecting():
    r = ble_sniff.format_report(ble_sniff.summarise(_pcap(_adv(0x0)), follow=RESMED))
    assert "nothing connected to it" in r


def test_verdict_explains_a_device_never_seen():
    r = ble_sniff.format_report(ble_sniff.summarise(_pcap(_adv(0x0, PHONE_WIRE)), follow=RESMED))
    assert "never seen advertising" in r


def test_verdict_without_a_follow_target_states_the_zero_plainly():
    r = ble_sniff.format_report(ble_sniff.summarise(_pcap(_adv(0x0))))
    assert "NO connection was followed" in r
    assert "never seen advertising" not in r


def test_report_marks_the_followed_device_and_names_reserved_pdus():
    s = ble_sniff.summarise(_pcap(_adv(0x0), _connect_ind(PHONE_WIRE, RESMED_WIRE), _adv(0xF)), follow=RESMED)
    r = ble_sniff.format_report(s)
    assert "<-- followed device" in r
    assert "reserved-0xF" in r
    assert "ADV_IND" in r


def test_main_reports_and_succeeds(tmp_path, capsys):
    p = tmp_path / "c.pcap"
    p.write_bytes(_pcap(_adv(0x0)))
    assert ble_sniff.main([str(p), RESMED]) == 0
    assert "VERDICT" in capsys.readouterr().out


def test_main_without_arguments_prints_usage():
    assert ble_sniff.main([]) == 2


def test_unreadable_file_is_loud_not_empty(tmp_path, capsys):
    """The 2026-09-04 confusion: a read failure printed like an empty capture."""
    rc = ble_sniff.main([str(tmp_path / "absent.pcap")])
    err = capsys.readouterr().err
    assert rc == 1
    assert "cannot read" in err
    assert "VERDICT" not in err


def test_malformed_file_is_loud(tmp_path, capsys):
    p = tmp_path / "bad.pcap"
    p.write_bytes(b"\x00" * 8)
    assert ble_sniff.main([str(p)]) == 1
    assert "not a pcap" in capsys.readouterr().err


# ── boundary and ordering cases the first round of tests never produced ────────────────────────
# Every test below was written because a surviving mutant named the exact input the fixtures could
# not express. They are not padding: each one changes a verdict on some real capture.


def test_a_header_only_pcap_is_valid_and_yields_nothing():
    """Exactly the global header: a capture that recorded zero packets, not a broken file."""
    assert list(ble_sniff.iter_packets(_pcap())) == []


def test_a_record_ending_exactly_at_eof_is_accepted():
    data = _pcap(_adv(0x0))
    assert len(list(ble_sniff.iter_packets(data))) == 1


def test_truncation_error_states_how_many_bytes_actually_remain():
    data = bytearray(_pcap(_adv(0x0)))
    off = ble_sniff._PCAP_GLOBAL_HEADER_LEN
    remaining = len(data) - off - ble_sniff._PCAP_RECORD_HEADER_LEN
    data[off + 8 : off + 12] = struct.pack("<I", 9999)
    with pytest.raises(ble_sniff.SniffError) as exc:
        list(ble_sniff.iter_packets(bytes(data)))
    assert "%d remain" % remaining in str(exc.value)


def test_the_first_access_address_anchors_the_header_not_the_last():
    """A payload that repeats the access address must not move the parse to the later copy."""
    pkt = _adv(0x0) + AA + bytes([ble_sniff.CONNECT_IND, 0x0C]) + PHONE_WIRE
    s = ble_sniff.summarise(_pcap(pkt))
    assert s["pdus"] == {0x0: 1}
    assert s["advertisers"] == {RESMED: 1}
    assert s["connects"] == []


def test_an_access_address_at_offset_zero_is_still_advertising():
    """No nordic pseudo-header: `find` returns 0, which is a hit, not a miss."""
    s = ble_sniff.summarise(_pcap(_adv(0x0, prefix=b"")))
    assert s["adv_channel"] == 1
    assert s["data_channel"] == 0


def test_data_channel_packets_accumulate():
    s = ble_sniff.summarise(_pcap(*(_nordic(b * 8) for b in (b"\xde\xad", b"\xbe\xef", b"\xca\xfe"))))
    assert s["data_channel"] == 3


def test_a_data_channel_packet_does_not_end_the_scan():
    s = ble_sniff.summarise(_pcap(_nordic(b"\xde\xad" * 8), _adv(0x0), _adv(0x0)))
    assert s["data_channel"] == 1
    assert s["adv_channel"] == 2


def test_connect_ind_reads_only_the_two_addresses_not_the_lldata():
    """A real CONNECT_IND carries 22 bytes of LLData after the addresses."""
    body = PHONE_WIRE + RESMED_WIRE + bytes(range(22))
    s = ble_sniff.summarise(_pcap(_adv(ble_sniff.CONNECT_IND, body)), follow=RESMED)
    assert s["connects"] == [("66:55:44:33:22:11", RESMED)]
    assert s["follow_connects"] == 1


def test_an_absent_followed_device_counts_zero_not_none():
    s = ble_sniff.summarise(_pcap(_adv(0x0, PHONE_WIRE)), follow=RESMED)
    assert s["follow_adv_packets"] == 0


def test_pdu_types_are_listed_most_frequent_first():
    """The frequent type is deliberately the HIGHER-numbered one, so 'sorted by count' and
    'sorted by type' disagree — otherwise the ordering claim is untestable."""
    s = ble_sniff.summarise(_pcap(_adv(0x0), _adv(0x2), _adv(0x2)))
    lines = [ln for ln in ble_sniff.format_report(s).splitlines() if ln.startswith("  ADV_")]
    assert lines[0].split()[0] == "ADV_NONCONN_IND"
    assert lines[1].split()[0] == "ADV_IND"


def test_advertisers_are_listed_most_frequent_first_and_capped_at_eight():
    addrs = [bytes([i]) + b"\x00" * 5 for i in range(1, 11)]
    pkts = []
    for n, a in enumerate(addrs, start=1):
        pkts.extend([_adv(0x0, a)] * n)
    s = ble_sniff.summarise(_pcap(*pkts))
    body = ble_sniff.format_report(s).split("top advertisers:")[1].strip().splitlines()
    assert len(body) == 8
    counts = [int(ln.split()[1]) for ln in body]
    assert counts == sorted(counts, reverse=True)
    assert counts[0] == 10


def test_only_the_followed_device_is_starred_in_each_listing():
    s = ble_sniff.summarise(
        _pcap(
            _adv(0x0),
            _adv(0x0, PHONE_WIRE),
            _connect_ind(PHONE_WIRE, RESMED_WIRE),
            _connect_ind(RESMED_WIRE, PHONE_WIRE),
        ),
        follow=RESMED,
    )
    report = ble_sniff.format_report(s)
    starred = [ln for ln in report.splitlines() if "<-- followed device" in ln]
    assert len(starred) == 2  # one CONNECT_IND row, one advertiser row
    assert all(RESMED in ln for ln in starred)
    # A CONNECT_IND is starred by its ADVERTISER, so the row initiated BY the phone is starred and
    # the row initiated by the CPAP is not. Check the advertiser listing, where one row per device
    # makes the claim unambiguous.
    listing = report.split("top advertisers:")[1].strip().splitlines()
    assert [("<--" in ln) for ln in listing] == [RESMED in ln for ln in listing]


def test_a_zero_length_record_is_read_not_refused():
    """A record header ending exactly at EOF with no payload is well-formed, not truncation."""
    data = _pcap() + struct.pack("<IIII", 0, 0, 0, 0)
    assert list(ble_sniff.iter_packets(data)) == [b""]


def test_a_packet_with_no_pdu_octet_does_not_end_the_scan():
    s = ble_sniff.summarise(_pcap(b"\x01\x02" + AA, _adv(0x0), _adv(0x0)))
    assert s["adv_channel"] == 3
    assert s["pdus"] == {0x0: 2}


def test_the_followed_marker_is_exactly_the_expected_suffix():
    """Asserting the substring lets a mutated marker through; assert the line ENDS with it."""
    s = ble_sniff.summarise(_pcap(_adv(0x0), _connect_ind(PHONE_WIRE, RESMED_WIRE)), follow=RESMED)
    marked = [ln for ln in ble_sniff.format_report(s).splitlines() if "followed device" in ln]
    assert len(marked) == 2
    assert all(ln.endswith("  <-- followed device") for ln in marked)


def test_usage_names_the_arguments_on_stderr(capsys):
    assert ble_sniff.main([]) == 2
    err = capsys.readouterr().err
    assert "usage: ble_sniff.py <capture.pcap> [MAC-to-follow]" in err


def test_main_passes_the_follow_argument_through_to_the_report(tmp_path, capsys):
    """Without this, `follow` could be dropped in main and every test still passes."""
    p = tmp_path / "c.pcap"
    p.write_bytes(_pcap(_adv(0x0)))
    assert ble_sniff.main([str(p), RESMED]) == 0
    out = capsys.readouterr().out
    assert RESMED in out
    assert "nothing connected to it" in out


def test_main_without_a_follow_argument_reports_the_plain_zero(tmp_path, capsys):
    p = tmp_path / "c.pcap"
    p.write_bytes(_pcap(_adv(0x0)))
    assert ble_sniff.main([str(p)]) == 0
    out = capsys.readouterr().out
    assert "NO connection was followed" in out
    assert "nothing connected to it" not in out


# ── CRC honesty + capture span (VIGIL-BLUETOOTH-ADAPTERS-2026-09-05 F1/F2) ─────────────────────
# Measured on the box 2026-09-05: 14 % of the overnight capture's records were CRC-bad, and this
# module reported 262 CONNECT_INDs where tshark (crcok==1) found 12 — 95 % bit-flip noise. And the
# same capture had silently stopped producing packets 2 h into a 7.4 h window; nothing reported a
# span, so the file's mtime passed for its coverage. Layout facts the builder below encodes were
# derived from the real capture and verified against tshark on all 20,824 records (crc-bad count
# matched exactly): 7-byte prefix (board · LE16 payload-len · protover=2 · LE16 counter ·
# packet-id=6/EVENT) then a length-prefixed payload header whose SECOND octet is flags, bit0=CRC-ok.


def _nordic(ble: bytes, *, flags: int = 0x01, protover: int = 2, packet_id: int = 6, plen_delta: int = 0) -> bytes:
    """A real nRF Sniffer v2 EVENT record around `ble` (which is AA + header + body)."""
    body = bytes([10, flags, 38, 56, 0, 0, 0, 0, 0, 0]) + ble
    return (
        bytes([0])
        + struct.pack("<H", len(body) + plen_delta)
        + bytes([protover])
        + b"\x00\x00"
        + bytes([packet_id])
        + body
    )


def _pcap_ts(*records: tuple[int, int, bytes]) -> bytes:
    """Like `_pcap`, but each record carries an explicit (ts_sec, ts_usec)."""
    out = bytearray(b"\xd4\xc3\xb2\xa1" + b"\x00" * 20)
    for ts, tu, p in records:
        out += struct.pack("<IIII", ts, tu, len(p), len(p)) + p
    return bytes(out)


def test_crc_bad_record_is_excluded_from_every_counter():
    good = _nordic(_adv(0x0, prefix=b""))
    bad = _nordic(_adv(0x0, prefix=b""), flags=0x00)
    s = ble_sniff.summarise(_pcap(good, bad, bad), follow=RESMED)
    assert s["total"] == 3
    assert s["crc_bad"] == 2
    assert s["adv_channel"] == 1
    assert s["pdus"] == {0x0: 1}
    assert s["advertisers"] == {RESMED: 1}
    assert s["follow_adv_packets"] == 1


def test_crc_bad_connect_ind_is_not_a_connect():
    """The 262-vs-12 defect itself: a corrupted CONNECT_IND must not enter the connect list."""
    bad = _nordic(_adv(ble_sniff.CONNECT_IND, PHONE_WIRE + RESMED_WIRE, prefix=b""), flags=0x00)
    s = ble_sniff.summarise(_pcap(bad), follow=RESMED)
    assert s["connects"] == []
    assert s["follow_connects"] == 0
    assert s["crc_bad"] == 1


def test_crc_bad_data_channel_record_is_excluded_from_the_verdict():
    """A corrupted record without the access address must not fabricate 'GATT is present'."""
    s = ble_sniff.summarise(_pcap(_nordic(b"\xde\xad\xbe\xef" * 4, flags=0x00)))
    assert s["data_channel"] == 0
    assert s["crc_bad"] == 1
    assert "NO connection was followed" in ble_sniff.format_report(s)


def test_crc_uses_only_bit_zero_of_the_flags():
    """Other flag bits (direction/encrypted/MIC/PHY) must neither save nor damn a record."""
    s = ble_sniff.summarise(_pcap(_nordic(_adv(0x0, prefix=b""), flags=0xFE)))
    assert s["crc_bad"] == 1
    s2 = ble_sniff.summarise(_pcap(_nordic(_adv(0x0, prefix=b""), flags=0x03)))
    assert s2["crc_bad"] == 0
    assert s2["pdus"] == {0x0: 1}


def test_a_record_without_a_nordic_header_is_counted_not_guessed():
    """Every pre-existing fixture in this file, and any non-nRF pcap: no header, no CRC claim."""
    s = ble_sniff.summarise(_pcap(_adv(0x0)))
    assert s["crc_bad"] == 0
    assert s["pdus"] == {0x0: 1}


def test_near_miss_nordic_headers_do_not_claim_the_crc_bit():
    """Wrong protover, wrong packet id, or an inconsistent payload length: the flags octet is
    NOT trusted, so a zero there must not silently discard a countable record."""
    ble = _adv(0x0, prefix=b"")
    for miss in (
        _nordic(ble, flags=0x00, protover=4),
        _nordic(ble, flags=0x00, packet_id=2),
        _nordic(ble, flags=0x00, protover=3, packet_id=5),
        _nordic(ble, flags=0x00, packet_id=5),
        _nordic(ble, flags=0x00, plen_delta=1),
    ):
        s = ble_sniff.summarise(_pcap(miss))
        assert s["crc_bad"] == 0
        assert s["pdus"] == {0x0: 1}


def test_a_record_too_short_for_a_nordic_header_is_counted_and_witnesses_nothing():
    """Three stray bytes were a data-channel packet, and the capture read PASS."""
    s = ble_sniff.summarise(_pcap(b"\x00" * 10, b"\x00" * 3, _adv(0x0)))
    assert (s["total"], s["crc_bad"], s["data_channel"], s["adv_channel"]) == (3, 0, 0, 1)
    assert (s["no_crc_claim"], s["unclassified"]) == (3, 2), "an advertising address still classifies a record"
    v = ble_sniff.verdict_object(s, "x.pcap")
    assert v["status"] == "UNKNOWN", "2 records that nothing classified cannot show that no link was followed"
    assert v["population"] == {"checked": 1, "eligible": 3, "excluded": 2}
    assert (v["result"]["no_crc_claim"], v["result"]["unclassified"]) == (3, 2)
    assert "2 record(s) carry no CRC claim and no advertising address" in v["reason"]
    assert "NO connection was followed" not in v["reason"]
    assert "  no crc claim    : 3 (2 not classified)" in ble_sniff.format_report(s)


def test_a_summary_with_no_device_to_follow_counts_none_for_it():
    s = ble_sniff.summarise(_pcap(_adv(0x0), _connect_ind(PHONE_WIRE, RESMED_WIRE)))
    assert (s["follow"], s["follow_adv_packets"], s["follow_connects"]) == (None, 0, 0)
    assert len(s["connects"]) == 1 and s["advertisers"] == {RESMED: 1}


def test_the_sample_object_states_each_of_its_values():
    v = ble_sniff.verdict_sample()
    assert v["population"] == {"checked": 2, "eligible": 3, "excluded": 1}
    assert v["result"] == {
        "total": 3,
        "crc_bad": 1,
        "no_crc_claim": 0,
        "unclassified": 0,
        "adv_channel": 1,
        "data_channel": 1,
        "follow": None,
        "follow_adv_packets": 0,
        "follow_connects": 0,
    }
    assert v["evidence"] == ["capture-host/ble_sniff.py", "<synthetic summary>"]
    assert v["producedBy"]["tool"] == "capture-host/ble_sniff.py"


def test_an_unknown_verdict_keeps_the_two_counts_of_the_followed_device():
    """The counts are the only pointer to the PHY or to a link that never opened. The causes stay out,
    because a record that nothing classified can also be a CONNECT_IND or an advertisement."""
    s = ble_sniff.summarise(_pcap(_adv(0x0), _adv(0x0), _connect_ind(PHONE_WIRE, RESMED_WIRE), b"\x00" * 3), RESMED)
    assert s["unclassified"] == 1
    reason = ble_sniff.verdict_object(s, "x.pcap")["reason"]
    assert f"hold 1 CONNECT_IND(s) for {RESMED} and 2 advertisement(s) of it." in reason
    assert "did not track it" not in reason and "nothing connected" not in reason
    bare = ble_sniff.summarise(_pcap(_adv(0x0), b"\x00" * 3))
    assert "CONNECT_IND" not in ble_sniff.verdict_object(bare, "x.pcap")["reason"]


def test_a_witness_stands_beside_a_record_that_nothing_classified():
    s = ble_sniff.summarise(_pcap(_nordic(b"\xde\xad" * 8), b"\x00" * 3))
    assert (s["data_channel"], s["unclassified"]) == (1, 1)
    assert ble_sniff.verdict_object(s, "x.pcap")["status"] == "PASS"


def test_a_claimless_ADVERTISING_record_leaves_the_FAIL():
    """The tool classified it, so nothing in the capture can be the witness."""
    s = ble_sniff.summarise(_pcap(_adv(0x0)))
    assert (s["no_crc_claim"], s["unclassified"]) == (1, 0)
    assert ble_sniff.verdict_object(s, "x.pcap")["status"] == "FAIL"


def test_a_good_crc_record_makes_no_claimless_count():
    s = ble_sniff.summarise(_pcap(_nordic(_adv(0x0, prefix=b"")), _nordic(b"\xde\xad" * 8), _nordic(b"\x01", flags=0)))
    assert (s["adv_channel"], s["data_channel"], s["crc_bad"]) == (1, 1, 1)
    assert (s["no_crc_claim"], s["unclassified"]) == (0, 0)
    r = ble_sniff.format_report(s)
    assert "  no crc claim    : 0 (0 not classified)" in r
    assert "carry no CRC claim" not in ble_sniff.format_report(ble_sniff.summarise(_pcap(_adv(0x0)))), (
        "a claim-less advertising record is classified, so the headline does not name it"
    )


def test_a_capture_with_no_record_to_classify_is_not_run():
    v = ble_sniff.verdict_object(ble_sniff.summarise(_pcap(b"\x00" * 3, _nordic(b"\x01", flags=0))), "x.pcap")
    assert v["status"] == "NOT_RUN"
    assert v["population"] == {"checked": 0, "eligible": 2, "excluded": 2}
    assert v["reason"] == (
        "1 of 2 records failed CRC and 1 carry no CRC claim and no advertising address — nothing was classified"
    )
    assert v["evidence"] == ["capture-host/ble_sniff.py", "x.pcap"]
    assert v["producedBy"]["tool"] == "capture-host/ble_sniff.py"


def test_the_reason_of_a_FAIL_is_the_whole_headline_on_one_line():
    v = ble_sniff.verdict_object(ble_sniff.summarise(_pcap(_adv(0x0)), follow=RESMED), "x.pcap")
    assert v["status"] == "FAIL"
    assert v["reason"] == (
        "VERDICT: 0 data-channel packets — NO connection was followed, so there is no GATT here. "
        f"{RESMED} advertised 1 time(s) and nothing connected to it during this capture. "
        "A sniffer can only follow a link it sees OPEN: capture across a fresh connect."
    )


def test_crc_bad_records_still_extend_the_span():
    """A corrupted record is still a record IN TIME — excluding it from the span would shrink
    the very number that exists to expose a capture that died early."""
    s = ble_sniff.summarise(_pcap_ts((100, 500000, _nordic(_adv(0x0, prefix=b""), flags=0x00)), (200, 0, _adv(0x0))))
    assert s["first_ts"] == pytest.approx(100.5)
    assert s["last_ts"] == pytest.approx(200.0)
    assert s["duration_s"] == pytest.approx(99.5)


def test_capture_span_is_last_minus_first():
    s = ble_sniff.summarise(_pcap_ts((100, 500000, _adv(0x0)), (460, 900000, _adv(0x0))))
    assert s["duration_s"] == pytest.approx(360.4)


def test_capture_span_survives_out_of_order_records():
    """min/max over all records, not first-seen/last-seen."""
    s = ble_sniff.summarise(_pcap_ts((460, 900000, _adv(0x0)), (100, 500000, _adv(0x0))))
    assert s["first_ts"] == pytest.approx(100.5)
    assert s["last_ts"] == pytest.approx(460.9)
    assert s["duration_s"] == pytest.approx(360.4)


def test_an_empty_capture_has_no_span():
    s = ble_sniff.summarise(_pcap())
    assert s["first_ts"] is None
    assert s["last_ts"] is None
    assert s["duration_s"] is None
    assert "capture span      : no packets" in ble_sniff.format_report(s)


def test_report_prints_the_span_with_utc_endpoints():
    """The 2026-09-04 overnight capture read as 7.4 h by mtime and held 2 h of packets; the span
    line is what would have said so. Endpoints render in UTC (Clock Contract: display via UTC)."""
    s = ble_sniff.summarise(_pcap_ts((1788628423, 215216, _adv(0x0)), (1788628783, 615216, _adv(0x0))))
    r = ble_sniff.format_report(s)
    assert "capture span      : 360.4 s (2026-09-05T17:13:43Z -> 2026-09-05T17:19:43Z)" in r


def test_report_states_the_crc_exclusion_even_at_zero():
    """An absent line and a zero are different facts (§4b): the exclusion is always stated."""
    r = ble_sniff.format_report(ble_sniff.summarise(_pcap(_adv(0x0))))
    assert "  crc-bad excluded: 0" in r
    r2 = ble_sniff.format_report(ble_sniff.summarise(_pcap(_nordic(_adv(0x0, prefix=b""), flags=0x00))))
    assert "  crc-bad excluded: 1" in r2


# ── the nightly audit (VIGIL-BLUETOOTH-ADVERSARIAL-AUDIT D3) ──────────────────────────────────────
# `tepna-sniff.sh` records a bounded all-advertising capture every night and asks two questions of
# it. Both are answered here as pure functions of the summary, so the shell test only has to prove
# the plumbing.

SENA = "AA:BB:CC:DD:E0:B0"  # one of OUR adapters
SENA_WIRE = bytes.fromhex("b0e0ddccbbaa")
RING = "AA:BB:CC:DD:E0:10"  # one of OUR devices
RING_WIRE = bytes.fromhex("10e0ddccbbaa")
STRANGER_WIRE = bytes.fromhex("665544332211")
STRANGER = "11:22:33:44:55:66"


def _night(*payloads, span_s=590.0):
    """A capture whose packets span `span_s` seconds — the audit's window input."""
    stamped = [(100 + int(span_s * i / max(1, len(payloads) - 1)), 0, p) for i, p in enumerate(payloads)]
    return ble_sniff.summarise(_pcap_ts(*stamped))


def test_audit_passes_a_full_window_with_only_our_own_connects():
    s = _night(_adv(0x0, RING_WIRE), _connect_ind(SENA_WIRE, RING_WIRE), _adv(0x0, RING_WIRE))
    a = ble_sniff.audit(s, 600, {RING}, {SENA})
    assert a["ok"] and a["problems"] == []
    assert a["foreign"] == []
    assert a["heard"] == [RING]
    r = ble_sniff.format_audit(a)
    assert "AIR AUDIT: OK" in r
    assert "foreign connects: 0" in r  # stated at zero, never omitted
    assert "1 configured, 1 heard" in r


def test_audit_fails_a_capture_that_died_early_the_F2_shape():
    """2 h of a 7.4 h window read as 'the night' by mtime. The audit reads the packets."""
    s = _night(_adv(0x0), _adv(0x0), span_s=7168)
    a = ble_sniff.audit(s, 26640, {RING}, set(), ran_full_window=False)
    assert not a["ok"]
    assert a["window"].startswith("captured 7168.0 s of 26640 s expected")
    assert "died 19472 s early" in a["window"]
    assert "window:" in a["problems"][0]


def test_audit_accepts_the_handshake_and_teardown_shortfall():
    """A healthy 600 s run spans ~590 s (firmware handshake + SIGINT teardown). Not a red."""
    s = _night(_adv(0x0), _adv(0x0), span_s=0.8 * 600)
    assert ble_sniff.audit(s, 600, {RING}, set())["ok"]
    s = _night(_adv(0x0), _adv(0x0), span_s=0.8 * 600 - 0.5)
    assert not ble_sniff.audit(s, 600, {RING}, set())["ok"]


def test_audit_fails_an_empty_capture_by_name():
    """The extcap exits 0 on a LockedException (port busy) with a header-only pcap. Zero packets
    in a requested window is a failure, and it says so — never a quiet 'OK, nothing seen'."""
    a = ble_sniff.audit(ble_sniff.summarise(_pcap()), 600, {RING}, {SENA})
    assert not a["ok"]
    assert a["window"] == "no packets at all in a 600 s window"


def test_audit_without_a_window_judges_only_the_connects():
    s = _night(_adv(0x0), span_s=5)
    a = ble_sniff.audit(s, None, {RING}, {SENA})
    assert a["ok"] and a["window"] is None
    assert "window" not in ble_sniff.format_audit(a)


def test_audit_flags_a_stranger_connecting_to_our_device():
    """C1 on air: an initiator that is not one of our adapters opened a link to our ring."""
    s = _night(_connect_ind(STRANGER_WIRE, RING_WIRE), _adv(0x0, RING_WIRE))
    a = ble_sniff.audit(s, 600, {RING}, {SENA})
    assert not a["ok"]
    assert a["foreign"] == [(STRANGER, RING)]
    assert a["problems"] == ["1 foreign connect(s) to our devices"]
    r = ble_sniff.format_audit(a)
    assert "AIR AUDIT: FAILED — 1 foreign connect(s) to our devices" in r
    assert "%s -> %s  <-- NOT one of our adapters" % (STRANGER, RING) in r


def test_audit_ignores_strangers_connecting_to_neighbours_devices():
    """F3's four connects to a neighbour's device are the neighbour's business."""
    s = _night(_connect_ind(STRANGER_WIRE, PHONE_WIRE), _adv(0x0, RING_WIRE))
    a = ble_sniff.audit(s, 600, {RING}, {SENA})
    assert a["ok"] and a["foreign"] == []


def test_audit_with_no_adapter_list_calls_every_connect_to_us_foreign():
    """'Could not attribute' must read as a finding, not as clean."""
    s = _night(_connect_ind(SENA_WIRE, RING_WIRE), _adv(0x0, RING_WIRE))
    a = ble_sniff.audit(s, 600, {RING}, set())
    assert not a["ok"]
    assert a["foreign"] == [(SENA, RING)]
    assert "our adapters    : NONE listed — every connect to our devices counts as foreign" in ble_sniff.format_audit(a)


def test_audit_reports_both_problems_when_both_hold():
    s = _night(_connect_ind(STRANGER_WIRE, RING_WIRE), _adv(0x0), span_s=10)
    a = ble_sniff.audit(s, 600, {RING}, {SENA})
    assert len(a["problems"]) == 2
    assert a["problems"][0].startswith("window:")
    first, second = a["problems"]
    assert ble_sniff.format_audit(a).splitlines()[1] == f"AIR AUDIT: FAILED — {first}; {second}"


def test_audit_hears_a_device_that_only_appears_as_a_connect_target():
    """A device already being connected to may never advertise inside the window."""
    s = _night(_connect_ind(SENA_WIRE, RING_WIRE), _adv(0x0))
    assert ble_sniff.audit(s, None, {RING}, {SENA})["heard"] == [RING]


def _bad_crc(payload: bytes) -> bytes:
    """A v2 record around `payload` whose flags octet says the CRC failed."""
    return _nordic(payload, flags=0x00)


@pytest.mark.parametrize(
    ("payloads", "why"),
    [
        ([_bad_crc(_adv(0x0, RING_WIRE, prefix=b""))] * 3, "all 3 records failed CRC — nothing was classified"),
        (
            [_bad_crc(_adv(ble_sniff.CONNECT_IND, STRANGER_WIRE + RING_WIRE, prefix=b""))] * 3,
            "all 3 records failed CRC — nothing was classified",
        ),
        (
            [b"\x01\x02\x03"] * 3,
            "0 of 3 records failed CRC and 3 carry no CRC claim and no advertising address — nothing was classified",
        ),
    ],
    ids=["bad-crc", "bad-crc-foreign-connect", "stray-bytes"],
)
def test_audit_of_a_full_window_with_no_classified_record_is_not_OK(payloads, why):
    """The span counts every record, so 590 s of noise is a full window. The audit said OK there,
    beside a NOT_RUN verdict: "0 foreign connects" over records that nothing could read."""
    s = _night(*payloads)
    a = ble_sniff.audit(s, 600, {RING}, {SENA}, ran_full_window=True)
    assert a["window"] is None or "FELL BEHIND" in a["window"]
    assert a["problems"] == ["records: " + why]
    assert not a["ok"] and a["examined"] is False
    r = ble_sniff.format_audit(a)
    assert "AIR AUDIT: FAILED — records: " + why in r
    assert "  foreign connects: not examined, no record was classified" in r
    assert ble_sniff.verdict_object(s)["reason"] == why, "the audit and the verdict give one reason"


def test_audit_with_one_classified_record_among_noise_is_examined():
    """The control: one good record is enough, on either kind of channel."""
    noise = _bad_crc(_adv(0x0, prefix=b""))
    for good in (_nordic(_adv(0x0, RING_WIRE, prefix=b"")), _nordic(b"\x11\x22\x33\x44\x02\x03abc")):
        a = ble_sniff.audit(_night(noise, good, noise), 600, {RING}, {SENA})
        assert a["ok"] and a["problems"] == [] and a["examined"] is True
        assert "  foreign connects: 0 (0 of 3 records not classified)" in ble_sniff.format_audit(a).splitlines()


def test_audit_of_an_empty_capture_names_the_absence_one_time():
    """With a window the window line has the reason. With no window the records line has it: that
    call said OK over a capture with no packet."""
    empty = ble_sniff.summarise(_pcap())
    assert ble_sniff.audit(empty, 600, {RING}, {SENA})["problems"] == ["window: no packets at all in a 600 s window"]
    a = ble_sniff.audit(empty, None, {RING}, {SENA})
    assert a["problems"] == ["records: the capture carried 0 records — nothing was classified"]


def test_main_exits_3_when_no_record_was_classified(tmp_path, capsys):
    """`tepna-sniff.sh` takes its exit code and its log line from here."""
    p = tmp_path / "noise.pcap"
    p.write_bytes(_pcap(_bad_crc(_adv(0x0, prefix=b""))))
    assert ble_sniff.main([str(p), "--ours", RING]) == 3
    assert "AIR AUDIT: FAILED — records: all 1 records failed CRC" in capsys.readouterr().out


def test_device_addresses_reads_only_the_addresses(tmp_path):
    cfg = tmp_path / "config.yaml"
    cfg.write_text(
        "devices:\n"
        '  - name: ring\n    address: "aa:bb:cc:dd:e0:10"\n    bond_key: SECRET\n'
        "  - name: h10\n    address: ' AA:BB:CC:DD:E0:15 '\n"
        "  - name: muse\n"  # no address — a name-only entry contributes nothing
        "  -\n"  # a null entry (trailing dash) must not crash it
    )
    assert ble_sniff.device_addresses(str(cfg)) == {RING, "AA:BB:CC:DD:E0:15"}
    empty = tmp_path / "empty.yaml"
    empty.write_text("")
    assert ble_sniff.device_addresses(str(empty)) == set()


def test_main_two_positional_form_is_unchanged_and_prints_no_audit(tmp_path, capsys):
    p = tmp_path / "c.pcap"
    p.write_bytes(_pcap(_adv(0x0)))
    assert ble_sniff.main([str(p), RESMED]) == 0
    assert "AIR AUDIT" not in capsys.readouterr().out


def test_main_audit_options_exit_3_on_a_failed_audit_and_0_on_a_clean_one(tmp_path, capsys):
    cfg = tmp_path / "config.yaml"
    cfg.write_text("devices:\n  - address: %s\n" % RING)
    p = tmp_path / "night.pcap"
    p.write_bytes(_pcap_ts((100, 0, _connect_ind(STRANGER_WIRE, RING_WIRE)), (690, 0, _adv(0x0, RING_WIRE))))
    rc = ble_sniff.main(
        [
            str(p),
            "--expect-seconds",
            "600",
            "--config",
            str(cfg),
            "--adapters",
            "%s,%s" % (SENA.lower(), " 00:11:22:33:44:55 "),
        ]
    )
    out = capsys.readouterr().out
    assert rc == 3
    assert "VERDICT" in out and "AIR AUDIT: FAILED" in out
    assert "our adapters    : 00:11:22:33:44:55, %s" % SENA in out
    clean = tmp_path / "clean.pcap"
    clean.write_bytes(_pcap_ts((100, 0, _connect_ind(SENA_WIRE, RING_WIRE)), (690, 0, _adv(0x0, RING_WIRE))))
    assert ble_sniff.main([str(clean), "--expect-seconds", "600", "--ours", RING, "--adapters", SENA]) == 0
    assert "AIR AUDIT: OK" in capsys.readouterr().out


def test_main_audit_options_also_accept_the_follow_mac(tmp_path, capsys):
    p = tmp_path / "c.pcap"
    p.write_bytes(_pcap(_adv(0x0)))
    assert ble_sniff.main([str(p), RESMED, "--ours", RING]) == 0
    assert "AIR AUDIT: OK" in capsys.readouterr().out


def test_main_bad_option_values_are_usage_errors_not_tracebacks(tmp_path, capsys):
    p = tmp_path / "c.pcap"
    p.write_bytes(_pcap(_adv(0x0)))
    assert ble_sniff.main([str(p), "--expect-seconds"]) == 2  # value missing
    assert ble_sniff.main([str(p), "--expect-seconds", "soon"]) == 2  # not a number
    assert ble_sniff.main([str(p), "--config", str(tmp_path / "nope.yaml")]) == 2
    assert ble_sniff.main([str(p), RESMED, "extra"]) == 2  # three positionals
    assert capsys.readouterr().err.count("bad arguments") == 3


def test_main_an_unreadable_capture_under_audit_is_still_exit_1_not_3(tmp_path, capsys):
    rc = ble_sniff.main([str(tmp_path / "absent.pcap"), "--expect-seconds", "600"])
    assert rc == 1
    assert "cannot read" in capsys.readouterr().err


# ── which FAULT a short window names (the 2026-09-06 throughput measurement) ──────────────────────
def test_a_short_window_after_a_FULL_run_names_falling_behind_not_dying():
    """Measured on vigil 2026-09-06: the Nordic extcap pegs one core at 101 %, processes air at
    ~0.4x real time, and its newest packet advanced 44 s in 110 s of wall clock — so a 900 s window
    yields ~360 s of packets and the missing 60 % is always the END. The capture did not die; it
    fell behind. Reporting 'died early' there sends the operator after a crash that never happened
    and hides a throughput deficit that is systematic."""
    s = _night(_adv(0x0), _adv(0x0), span_s=360)
    a = ble_sniff.audit(s, 900, {RING}, set(), ran_full_window=True)
    assert "FELL BEHIND real time" in a["window"]
    assert "the END of the window" in a["window"]
    assert "died" not in a["window"]
    assert a["ok"], (
        "0.40 coverage on a run that SURVIVED its window is this hardware's normal state — measured "
        "0.41-0.51 across a night — so it is stated, not failed. A red every night on a hardware "
        "limit is a red nobody reads."
    )
    assert a["problems"] == []


def test_a_short_window_after_an_EARLY_exit_still_names_dying():
    """The other fault is real too — a LockedException, a crash, an unplugged dongle — and it is what
    the flag's absence means. F2's 2-h-of-7.4-h capture is this case."""
    s = _night(_adv(0x0), _adv(0x0), span_s=7168)
    a = ble_sniff.audit(s, 26640, {RING}, set(), ran_full_window=False)
    assert "the sniffer died 19472 s early" in a["window"]
    assert "FELL BEHIND" not in a["window"]
    assert not a["ok"], "a capture that ENDED early is the failure this check was built for"


def test_a_FULL_window_run_is_judged_against_the_FLOOR_not_the_fraction():
    """The two regimes, and why they are different questions. A capture that ENDED early failed to
    run — that is the F2 defect this check was built for, and 0.8 catches it. A capture that RAN and
    fell behind is this hardware's known state; failing it nightly would train the operator to skip
    the line, so it is judged against COVERAGE_FLOOR instead — below which the window is too thin for
    any verdict to rest on, which IS worth a red."""
    just_above = _night(_adv(0x0), _adv(0x0), span_s=0.30 * 900)
    assert ble_sniff.audit(just_above, 900, {RING}, set(), ran_full_window=True)["ok"]
    just_below = _night(_adv(0x0), _adv(0x0), span_s=0.20 * 900)
    a = ble_sniff.audit(just_below, 900, {RING}, set(), ran_full_window=True)
    assert not a["ok"]
    assert "under 25 % of it, so no verdict here is worth anything" in a["window"]
    # …and the SAME span, from a capture that ended early, fails on the other rule.
    assert not ble_sniff.audit(just_above, 900, {RING}, set(), ran_full_window=False)["ok"]


def test_an_invocation_that_does_not_SAY_refuses_to_attribute_a_cause():
    """A hand run has no `timeout` exit code to read, so it knows neither cause. Measured on the box
    2026-09-06: a peer ran this by hand on a real 900 s chunk and got "the sniffer died 457 s early"
    for a capture that had run its whole window — an operator sent after a crash that never happened,
    on the audit's first real firing. Absent knowledge is now stated as absent, not defaulted to a
    fault, which is the same absent-vs-zero rule the coverage line follows."""
    s = _night(_adv(0x0), _adv(0x0), span_s=442.9)
    a = ble_sniff.audit(s, 900, {RING}, set())  # no flag either way
    assert not a["ok"], "unknown provenance keeps the strict rule — it does not get the benefit"
    assert "did not say whether the capture process survived its window" in a["window"]
    assert "died" not in a["window"] and "FELL BEHIND" not in a["window"]


def test_main_accepts_the_flag_and_the_two_positional_form_is_untouched(tmp_path, capsys):
    p = tmp_path / "c.pcap"
    p.write_bytes(_pcap_ts((100, 0, _adv(0x0)), (460, 0, _adv(0x0))))
    assert ble_sniff.main([str(p), "--expect-seconds", "900", "--ours", RING, "--ran-full-window"]) == 0
    assert "FELL BEHIND real time" in capsys.readouterr().out
    assert ble_sniff.main([str(p), "--expect-seconds", "900"]) == 3
    out = capsys.readouterr().out
    assert "did not say whether the capture process survived" in out
    assert "the sniffer died" not in out, "no option was passed, so no cause may be asserted"
    assert ble_sniff.main([str(p), "--expect-seconds", "900", "--exited-early"]) == 3
    assert "the sniffer died 540 s early" in capsys.readouterr().out
    assert ble_sniff.main([str(p), RESMED]) == 0  # the 2026-09-04 form, unchanged
    assert "AIR AUDIT" not in capsys.readouterr().out


def test_coverage_is_stated_on_every_audit_including_a_PASSING_one():
    """Wren's point from the box, and the reason it is a contract rather than a nicety: a verdict of
    'no foreign connects' is worth what its coverage is worth, and nothing else in the output lets
    the reader tell cover=1.0 from cover=0.5. Measured there: 0.41 unfiltered, 0.51 filtered — this
    rig's NORMAL state. So the fraction is printed whether the window check passed or failed, the
    same rule that already prints `foreign connects: 0`."""
    passing = ble_sniff.audit(_night(_adv(0x0), _adv(0x0), span_s=880), 900, {RING}, set())
    assert passing["ok"]
    assert passing["cover"] == pytest.approx(880 / 900, abs=1e-3)
    r = ble_sniff.format_audit(passing)
    assert "coverage        : 0.98" in r, r
    behind = ble_sniff.audit(_night(_adv(0x0), _adv(0x0), span_s=462), 900, {RING}, set(), ran_full_window=True)
    assert behind["ok"], "the fell-behind regime passes; the coverage line is how it is read"
    assert "coverage        : 0.51" in ble_sniff.format_audit(behind)


def test_an_empty_capture_reports_no_coverage_rather_than_zero():
    """`cover` is None, not 0.0, when there are no packets: a fraction of zero and 'we measured
    nothing' are different facts, and the window line already names the absence."""
    a = ble_sniff.audit(ble_sniff.summarise(_pcap()), 600, {RING}, set())
    assert a["cover"] is None
    assert "coverage        : no packets at all" in ble_sniff.format_audit(a)


def test_no_window_requested_means_no_coverage_claim():
    a = ble_sniff.audit(_night(_adv(0x0), span_s=5), None, {RING}, set())
    assert a["cover"] is None
    assert "coverage" not in ble_sniff.format_audit(a)


# ── what the mutation gate found unobserved (2026-09-06) ─────────────────────────────────────────
def test_macs_splits_on_COMMAS_not_whitespace():
    """`--adapters "A,B"` is one shell word. Splitting on whitespace yields the single string "A,B",
    which then matches no initiator and silently turns every connect into a foreign one."""
    assert ble_sniff._macs("00:11:22:33:44:55,aa:bb:cc:dd:ee:ff") == {"00:11:22:33:44:55", "AA:BB:CC:DD:EE:FF"}
    assert ble_sniff._macs("a b") == {"A B"}, "whitespace is not a separator here"


def test_the_address_options_ACCUMULATE_rather_than_replace():
    """`--config` and `--ours` name the same set from two sources, and either may appear twice. If a
    later option REPLACED the set instead of joining it, a device named by the earlier one would stop
    being ours — and a connect to it would stop being reported."""
    cfg = tmp_cfg = None
    import tempfile, os

    fd, tmp_cfg = tempfile.mkstemp(suffix=".yaml")
    with os.fdopen(fd, "w") as fh:
        fh.write("devices:\n  - address: %s\n" % RING)
    try:
        # --ours FIRST, --config SECOND: with `ours = device_addresses(...)` the config branch would
        # discard what --ours had already contributed, and the reverse order would hide it.
        parsed = ble_sniff._parse_argv(
            [
                "x.pcap",
                "--ours",
                SENA,
                "--config",
                tmp_cfg,
                "--adapters",
                "11:11:11:11:11:11",
                "--adapters",
                "22:22:22:22:22:22",
            ]
        )
        assert parsed is not None
        _, _, _, ours, adapters, ran_full = parsed
        assert ours == {RING, SENA}, ours
        # …and the other order too, so neither branch can be the replacing one.
        other = ble_sniff._parse_argv(["x.pcap", "--config", tmp_cfg, "--ours", SENA])
        assert other is not None and other[3] == {RING, SENA}, other
        assert adapters == {"11:11:11:11:11:11", "22:22:22:22:22:22"}, adapters
        assert ran_full is None, (
            "the flag's ABSENCE is UNKNOWN, not the claim 'it exited early' — see ble_sniff.py's "
            "note on the default. This assertion previously read `is False`, written to kill a "
            "mutmut survivor, and in doing so it pinned the very default that made a hand run report "
            "'the sniffer died 457 s early' for a capture that had run its whole window."
        )
    finally:
        os.unlink(tmp_cfg)
    del cfg


def test_a_device_that_only_ADVERTISES_is_heard():
    """`heard` is advertisers OR connect targets. Requiring both would silence the ordinary case —
    a device advertising all night that nobody connected to."""
    s = _night(_adv(0x0, RING_WIRE), _adv(0x0, RING_WIRE))
    assert ble_sniff.audit(s, None, {RING}, set())["heard"] == [RING]


def test_the_passing_window_line_says_the_span_covers_it():
    """The PASS wording is a claim too, and nothing asserted it — so a mutant could blank it and the
    audit would report a window with no verdict at all."""
    a = ble_sniff.audit(_night(_adv(0x0), _adv(0x0), span_s=880), 900, {RING}, set())
    assert "  window          : span covers the requested window" in ble_sniff.format_audit(a)


def test_the_coverage_line_is_pinned_WHOLE_not_by_its_prefix():
    """A prefix assertion leaves the rest of the line unobserved: the seconds figure and the
    requested window can both be mutated while `coverage        : 0.51` still matches."""
    a = ble_sniff.audit(_night(_adv(0x0), _adv(0x0), span_s=462), 900, {RING}, set(), ran_full_window=True)
    assert "  coverage        : 0.51 (462.0 s) of 900 s requested" in ble_sniff.format_audit(a)


def test_the_fell_behind_line_names_HOW_MUCH_is_missing():
    a = ble_sniff.audit(_night(_adv(0x0), _adv(0x0), span_s=462), 900, {RING}, set(), ran_full_window=True)
    assert "the missing 438 s is the END of the window" in a["window"]


def test_device_addresses_propagates_an_unreadable_config(tmp_path):
    """`--config` naming a file that cannot be opened must raise, not return an empty set: an empty
    `ours` makes every foreign-connect check vacuously clean."""
    with pytest.raises(OSError):
        ble_sniff.device_addresses(str(tmp_path / "nope.yaml"))


def test_the_config_is_decoded_as_UTF_8_regardless_of_the_box_locale():
    """The encoding is PINNED at the call, and the only way to observe that is at the call: a config
    read under the platform default decodes differently on a box whose locale is not UTF-8, and a
    device address that comes back mojibake matches nothing — which reads as "no devices configured"
    and makes every foreign-connect check vacuously clean. Same reasoning as conftest's recorded
    subprocess double requiring its kwargs explicitly."""
    import builtins

    seen = {}
    real_open = builtins.open

    def spy(path, *a, **kw):
        seen["kw"] = kw
        return real_open(path, *a, **kw)

    import tempfile, os

    fd, cfg = tempfile.mkstemp(suffix=".yaml")
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write("devices:\n  - name: rïng\n    address: %s\n" % RING)
    builtins.open = spy
    try:
        assert ble_sniff.device_addresses(cfg) == {RING}
    finally:
        builtins.open = real_open
        os.unlink(cfg)
    assert seen["kw"].get("encoding") == "utf-8", (
        "the config read must pin utf-8 rather than inherit the locale: %r" % (seen.get("kw"),)
    )


def test_the_flag_is_a_THREE_state_contract_not_a_boolean():
    """Unknown / ran / exited-early are three answers, and only the first is a default. Pinning the
    default alone would let either explicit flag rot silently — which is how the wrong default
    survived a mutation gate in the first place."""

    def parse(*extra):
        got = ble_sniff._parse_argv(["x.pcap", *extra])
        assert got is not None
        return got[5]

    assert parse() is None, "said nothing ⇒ unknown"
    assert parse("--ran-full-window") is True, "the process survived its window"
    assert parse("--exited-early") is False, "the caller watched it exit"
    # …and each maps to its own sentence, so the three states are observable in the output too.
    short = _night(_adv(0x0), _adv(0x0), span_s=442.9)
    unknown = ble_sniff.audit(short, 900, {RING}, set())["window"]
    ran = ble_sniff.audit(short, 900, {RING}, set(), ran_full_window=True)["window"]
    early = ble_sniff.audit(short, 900, {RING}, set(), ran_full_window=False)["window"]
    assert "did not say" in unknown and "FELL BEHIND" not in unknown and "died" not in unknown
    assert "FELL BEHIND real time" in ran
    assert "the sniffer died" in early and "s early" in early
    assert len({unknown, ran, early}) == 3, "three states must not collapse into two sentences"


def test_a_capture_whose_packets_share_one_timestamp_spans_ZERO_not_one():
    """`span or 0.0` is not decoration: a capture with every packet at one instant has a span of
    exactly 0.0, which is falsy, and any non-zero default there would report time that was never
    captured. Distinct from the no-packets case, which the branch above it owns."""
    one = ble_sniff.summarise(_pcap_ts((100, 0, _adv(0x0))))
    assert one["duration_s"] == 0.0 and one["total"] == 1
    a = ble_sniff.audit(one, 900, {RING}, set())
    assert "captured 0.0 s of 900 s expected" in a["window"], a["window"]
    assert "900 s are missing" in a["window"], "the shortfall is the whole window, not 899"


def test_the_coverage_FLOOR_is_inclusive_at_its_boundary():
    """Exactly at the floor is not below it. The comparison and the problems guard must agree on
    that, or a capture sitting precisely on the boundary flips verdict depending on which one is
    read — the kind of disagreement that only ever shows up on the one night it matters."""
    at = _night(_adv(0x0), _adv(0x0), span_s=ble_sniff.COVERAGE_FLOOR * 900)
    a = ble_sniff.audit(at, 900, {RING}, set(), ran_full_window=True)
    assert a["ok"], "exactly at the floor still counts as covered"
    assert a["problems"] == []
    # …and the SENTENCE must agree with the verdict. The comparison and the problems guard are two
    # separate reads of the same boundary: flip only one and the audit still passes while telling the
    # operator "no verdict here is worth anything" — a verdict and its explanation contradicting each
    # other, which is worse than either being wrong alone.
    assert "FELL BEHIND real time" in a["window"], a["window"]
    assert "worth anything" not in a["window"]
    under = _night(_adv(0x0), _adv(0x0), span_s=ble_sniff.COVERAGE_FLOOR * 900 - 1)
    b = ble_sniff.audit(under, 900, {RING}, set(), ran_full_window=True)
    assert not b["ok"]
    assert b["window"] == (
        "captured 224.0 s of 900 s expected — the capture ran the whole window and still covered "
        "under 25 % of it, so no verdict here is worth anything"
    ), b["window"]


def test_the_below_floor_message_states_the_CONFIGURED_floor(monkeypatch):
    """The sentence must quote the floor it actually used, not a number that happens to match today.

    This is here because a mutant survived: `COVERAGE_FLOOR * 100` -> `* 101`. At the shipped 0.25
    both render "25" under `%.0f`, so no assertion against the shipped constant can tell them apart —
    and recording it as an equivalent mutant would have been a FALSE claim, because the two differ the
    moment the floor changes (0.70 renders 70 against 71). So the test moves the floor instead of
    arguing about it: an operator reading "under N %" is entitled to have N be the threshold that was
    applied."""
    monkeypatch.setattr(ble_sniff, "COVERAGE_FLOOR", 0.70)
    under = _night(_adv(0x0), _adv(0x0), span_s=0.5 * 900)  # under 0.70, over the old 0.25
    a = ble_sniff.audit(under, 900, {RING}, set(), ran_full_window=True)
    assert not a["ok"], "0.50 is below a 0.70 floor"
    assert "covered under 70 % of it" in a["window"], a["window"]


# ── an absent instrument reports the absence ─────────────────────────────────────────────────────


def test_absent_verdict_is_NOT_RUN_over_an_empty_population():
    """The nightly unit exits before a radio when the sniffer or the extcap is absent. That night
    examined nothing, so the verdict is NOT_RUN and the population carries no eligible record."""
    v = ble_sniff.absent_verdict("no-sniffer-on-bus")
    assert v["status"] == "NOT_RUN"
    assert v["gate"] == ble_sniff.VERDICT_GATE
    assert v["population"] == {"checked": 0, "eligible": 0, "excluded": 0}
    assert v["result"] is None
    assert "no nRF Sniffer" in v["reason"]
    assert v["evidence"] == ["capture-host/ble_sniff.py", "capture-host/tepna-sniff.sh"]
    assert v["producedBy"]["tool"] == "capture-host/ble_sniff.py"


def test_absent_verdict_names_the_extcap_branch_apart_from_the_bus_branch():
    """Two causes, two reasons: a borrowed reason would make the two nights read the same."""
    bus = ble_sniff.absent_verdict("no-sniffer-on-bus")["reason"]
    extcap = ble_sniff.absent_verdict("extcap-missing")["reason"]
    assert bus != extcap
    assert "extcap" in extcap


def test_main_absent_prints_the_object_alone_and_succeeds(capsys):
    """The shell redirects this stdout into the record, so the object must stand alone there."""
    assert ble_sniff.main(["--absent", "no-sniffer-on-bus"]) == 0
    out = capsys.readouterr().out
    assert json.loads(out)["status"] == "NOT_RUN"


def test_main_absent_refuses_a_reason_it_does_not_know(capsys):
    """The reason set is closed, so a typo must refuse rather than invent a reason."""
    assert ble_sniff.main(["--absent", "sniffer-fell-off"]) == 2
    assert "sniffer-fell-off" in capsys.readouterr().err


def test_main_prints_the_report_and_the_object_as_two_readable_things(tmp_path, capsys):
    """The prose report and the object are both load-bearing, and the object carries the capture
    path. One `print` that lost its argument would leave a reader the word None and a gate nothing."""
    p = tmp_path / "c.pcap"
    p.write_bytes(_pcap(_adv(0x0)))
    assert ble_sniff.main([str(p)]) == 0
    out = capsys.readouterr().out
    assert "packets           : 1" in out, out
    obj = json.loads(out.strip().splitlines()[-1])
    assert obj["schema"] == "tepna.verdict/1"
    assert obj["evidence"][1] == str(p), "the capture path reaches the object, never a placeholder"


def test_main_verdict_sample_prints_the_object_indented_for_a_reader(capsys):
    """The adoption gate parses this stdout, and a person reads it. One space of indent keeps both:
    the object spans lines, and each key sits one space in."""
    assert ble_sniff.main(["--verdict-sample"]) == 0
    out = capsys.readouterr().out
    lines = out.strip().splitlines()
    assert len(lines) > 1, out
    assert lines[1].startswith(' "'), lines[1]
    assert not lines[1].startswith("  "), lines[1]
    assert json.loads(out)["schema"] == "tepna.verdict/1"


# ── the three small limits, and the count beside the statement (Wren #22570, Dipper #21257) ─────────

DATA = b"\xde\xad\xbe\xef" * 4


def _counts(*records: bytes) -> tuple[int, int, int, int]:
    s = ble_sniff.summarise(_pcap(*records))
    return s["adv_channel"], s["data_channel"], s["crc_bad"], s["unclassified"]


def test_version_3_data_packets_with_a_good_checksum_are_the_witness():
    s = ble_sniff.summarise(_pcap(*[_nordic(DATA, protover=3)] * 3))
    assert (s["data_channel"], s["no_crc_claim"], s["unclassified"]) == (3, 0, 0)
    assert ble_sniff.verdict_object(s, "x.pcap")["status"] == "PASS"


@pytest.mark.parametrize("flags,problems,bad", [(0x00, 1, 1), (0x01, 1, 0)])
def test_a_version_3_foreign_connect_counts_only_with_a_good_checksum(flags, problems, bad):
    ble = _adv(ble_sniff.CONNECT_IND, PHONE_WIRE + RESMED_WIRE, prefix=b"")
    good = _nordic(_adv(0x0, prefix=b""), protover=3, packet_id=2)
    s = ble_sniff.summarise(_pcap(good, _nordic(ble, flags=flags, protover=3, packet_id=2)))
    a = ble_sniff.audit(s, None, {RESMED}, set())
    assert s["crc_bad"] == bad
    assert len(a["foreign"]) == 1 - bad
    assert a["ok"] is bool(bad)


def test_in_version_3_the_packet_id_names_the_channel_and_not_the_address():
    """Periodic advertising has an access address of its own: id 2 stays advertising, with no PDU read."""
    assert _counts(_nordic(DATA, protover=3, packet_id=2)) == (1, 0, 0, 0)
    assert ble_sniff.summarise(_pcap(_nordic(DATA, protover=3, packet_id=2)))["pdus"] == {}
    adv = _adv(0x0, prefix=b"")
    assert _counts(_nordic(adv, protover=3, packet_id=6)) == (0, 1, 0, 0)
    assert _counts(_nordic(adv, protover=2, packet_id=6)) == (1, 0, 0, 0)


def test_a_periodic_advertising_packet_does_not_end_the_scan():
    adv = _nordic(_adv(0x0, prefix=b""), protover=3, packet_id=2)
    s = ble_sniff.summarise(_pcap(_nordic(DATA, protover=3, packet_id=2), adv))
    assert s["adv_channel"] == 2 and s["pdus"] == {0x0: 1}


@pytest.mark.parametrize("protover", [2, 3])
@pytest.mark.parametrize("octets,want", [(0, (0, 0, 0, 1)), (5, (0, 0, 0, 1)), (6, (0, 1, 0, 0))])
def test_a_good_flag_with_no_radio_packet_is_no_witness(protover, octets, want):
    """An access address and a PDU header are 6 octets: 5 hold no packet, 6 hold an empty one."""
    assert _counts(_nordic(DATA[:octets], protover=protover)) == want


def test_a_bad_flag_with_no_radio_packet_stays_a_bad_checksum():
    assert _counts(_nordic(b"", flags=0x00)) == (0, 0, 1, 0)


def test_only_header_records_are_not_run():
    s = ble_sniff.summarise(_pcap(*[_nordic(b"")] * 3))
    v = ble_sniff.verdict_object(s, "x.pcap")
    assert v["status"] == "NOT_RUN" and v["population"] == {"checked": 0, "eligible": 3, "excluded": 3}


@pytest.mark.parametrize("protover", [2, 3])
def test_the_advertising_address_inside_a_data_payload_is_payload(protover):
    ble = DATA + ble_sniff.ADV_ACCESS_ADDRESS + bytes([ble_sniff.CONNECT_IND, 0x0C]) + PHONE_WIRE + RESMED_WIRE
    s = ble_sniff.summarise(_pcap(_nordic(ble, protover=protover)), follow=RESMED)
    assert (s["data_channel"], s["adv_channel"], s["connects"], s["pdus"]) == (1, 0, [], {})
    assert ble_sniff.verdict_object(s, "x.pcap")["status"] == "PASS"


def test_the_audit_states_the_count_that_nothing_classified_beside_the_foreign_connects():
    adv = _nordic(_adv(0x0, prefix=b""))
    s = ble_sniff.summarise(_pcap(*[adv] * 36, *[b"\x00" * 3] * 4))
    a = ble_sniff.audit(s, None, {RESMED}, set())
    assert (a["unclassified"], a["total"], a["ok"]) == (4, 40, True)
    assert "  foreign connects: 0 (4 of 40 records not classified)" in ble_sniff.format_audit(a).splitlines()
    clean = ble_sniff.audit(ble_sniff.summarise(_pcap(adv)), None, {RESMED}, set())
    assert "  foreign connects: 0 (0 of 1 records not classified)" in ble_sniff.format_audit(clean).splitlines()


# ── the audit needs a device to check, and an advertiser is the device that advertised (#23822) ──


def test_an_audit_with_NO_DEVICE_TO_CHECK_is_a_problem_and_never_OK():
    """The foreign connect is in the capture, and with an empty device list nothing can name it."""
    s = _night(_adv(0x0), _connect_ind(PHONE_WIRE, RESMED_WIRE), span_s=600)
    a = ble_sniff.audit(s, 600, set(), set())
    assert a["problems"] == ["devices: the config names no device, so the audit cannot find a foreign connect"]
    assert a["ok"] is False and a["foreign"] == []
    assert "  foreign connects: not examined, no device to check" in ble_sniff.format_audit(a).splitlines()
    named = ble_sniff.audit(s, 600, {RESMED}, set())
    assert named["problems"] == ["1 foreign connect(s) to our devices"], "the control: the same capture, one device"


def test_no_classified_record_is_said_before_the_absent_device_list_never_instead_of_it():
    s = ble_sniff.summarise(_pcap(b"\x00" * 3))
    a = ble_sniff.audit(s, None, set(), set())
    assert [p.split(":")[0] for p in a["problems"]] == ["records", "devices"]
    b = ble_sniff.audit(s, None, {RESMED}, set())
    assert "  foreign connects: not examined, no record was classified" in ble_sniff.format_audit(b).splitlines()


@pytest.mark.parametrize("pdu", range(16))
def test_only_a_PDU_that_opens_with_the_advertiser_names_one(pdu):
    """SCAN_REQ opens with the scanner. The extended types open with a header. Neither is an advertiser."""
    s = ble_sniff.summarise(_pcap(_adv(pdu, PHONE_WIRE + RESMED_WIRE)))
    want = {ble_sniff.mac(PHONE_WIRE): 1} if pdu in (0x0, 0x1, 0x2, 0x4, 0x6) else {}
    assert s["advertisers"] == want
    assert (s["adv_channel"], s["pdus"]) == (1, {pdu: 1}), "each PDU stays counted under its own type"


def test_a_device_that_only_SCANS_was_not_heard_advertising():
    s = ble_sniff.summarise(_pcap(_adv(0x3, RESMED_WIRE + PHONE_WIRE)), RESMED)
    assert s["follow_adv_packets"] == 0
    assert ble_sniff.audit(s, None, {RESMED}, set())["heard"] == []


@pytest.mark.parametrize(
    "text, said",
    [
        ("devices:\n  - {key: k-made-up\nx: 1\n", "the config is not readable as YAML at line 3"),
        ("devices: \x01\n", "the config is not readable as YAML"),
        ("- a\n", "the config holds no list of devices"),
        ("devices: ring\n", "the config holds no list of devices"),
        ("devices: [ring]\n", "the config holds no list of devices"),
    ],
)
def test_a_config_that_names_no_devices_is_a_usage_error_and_quotes_nothing(tmp_path, capsys, text, said):
    """An empty address set would call each device of this box a foreign one, so the audit refuses."""
    p = tmp_path / "c.pcap"
    p.write_bytes(_pcap(_adv(0x0)))
    cfg = tmp_path / "config.yaml"
    cfg.write_text(text)
    with pytest.raises(ValueError) as got:
        ble_sniff.device_addresses(str(cfg))
    assert str(got.value) == said and (got.value.__suppress_context__ or got.value.__context__ is None)
    assert ble_sniff.main([str(p), "--config", str(cfg)]) == 2
    err = capsys.readouterr().err
    assert "bad arguments" in err and "made-up" not in err


def test_a_config_entry_that_is_empty_names_no_device(tmp_path):
    cfg = tmp_path / "config.yaml"
    cfg.write_text("devices:\n  -\n  - {name: x}\n")
    assert ble_sniff.device_addresses(str(cfg)) == set()


# ── the coded PHY: one octet between the access address and the PDU header ─────────────────────────
_CODED = 0x01 | 2 << 4


def _coded(ble: bytes, indicator: int) -> bytes:
    """The same radio packet as the coded PHY carries it: the coding indicator stands behind the address."""
    return ble[:4] + bytes([indicator]) + ble[4:]


@pytest.mark.parametrize(("protover", "packet_id"), [(2, 6), (3, 2)])
@pytest.mark.parametrize("indicator", [0, 1], ids=["S8", "S2"])
def test_a_connect_request_on_the_CODED_phy_names_its_two_devices(protover, packet_id, indicator):
    """The indicator was read as the PDU type (0 is ADV_IND), so a foreign connect stayed unseen."""
    pkt = _nordic(
        _coded(_connect_ind(PHONE_WIRE, RESMED_WIRE)[2:], indicator),
        flags=_CODED,
        protover=protover,
        packet_id=packet_id,
    )
    s = ble_sniff.summarise(_pcap(pkt), RESMED)
    assert s["pdus"] == {ble_sniff.CONNECT_IND: 1}
    assert s["connects"] == [(PHONE, RESMED)] and s["follow_connects"] == 1
    assert s["advertisers"] == {}, "the indicator gave an advertiser that does not exist"
    assert (s["adv_channel"], s["data_channel"], s["unclassified"]) == (1, 0, 0)


@pytest.mark.parametrize("flags", [0x01, 0x01 | 1 << 4, 0x01 | 3 << 4, 0x01 | 6 << 4, 0x81])
def test_no_other_phy_moves_the_header(flags):
    s = ble_sniff.summarise(_pcap(_nordic(_connect_ind(PHONE_WIRE, RESMED_WIRE)[2:], flags=flags)))
    assert s["connects"] == [(PHONE, RESMED)]


def test_a_record_with_no_claim_has_no_phy_to_read():
    """The octet at the place of the flags is any octet there, also one that looks like the coded PHY."""
    foreign = bytes(8) + bytes([_CODED]) + bytes(8) + _connect_ind(PHONE_WIRE, RESMED_WIRE)[2:]
    s = ble_sniff.summarise(_pcap(foreign))
    assert s["no_crc_claim"] == 1 and s["connects"] == [(PHONE, RESMED)]


def test_one_octet_of_a_coded_header_is_enough_to_read_the_pdu_type():
    cut = _nordic(_coded(ble_sniff.ADV_ACCESS_ADDRESS, 1) + b"\x05", flags=_CODED)
    assert ble_sniff.summarise(_pcap(cut))["pdus"] == {5: 1}


def test_a_data_packet_on_the_coded_phy_stays_the_witness():
    s = ble_sniff.summarise(_pcap(_nordic(b"\xde\xad" * 8, flags=_CODED)))
    assert (s["data_channel"], s["adv_channel"]) == (1, 0)
