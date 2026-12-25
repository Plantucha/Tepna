# tepna-capture — tests/test_muse_athena.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# Known-answer tests for the Muse S Athena tokeniser and unpackers (muse_athena.py, PURE).
# Every packet here is SYNTHETIC, packed bit by bit through a string of bits, a different method from
# the module's integer shifts. No captured packet is committed: a notification of the data
# characteristic carries the wearer's EEG, and captured fixtures stay off every public surface.

import json

import muse_athena as M


def _pack(values, width):
    """Pack fields LSB-first through a bit string (independent of the module's method)."""
    bits = "".join(format(v & ((1 << width) - 1), f"0{width}b")[::-1] for v in values)
    bits += "0" * (-len(bits) % 8)
    return bytes(int(bits[i : i + 8][::-1], 2) for i in range(0, len(bits), 8))


def _rec(tag, index, tick, data):
    return bytes([tag, index]) + tick.to_bytes(3, "little") + data


def _pkt(counter, *records):
    body = b"".join(records)
    return bytes([M.HEADER_LEN + len(body), counter]) + bytes(7) + body


def test_a_mixed_packet_tokenises_in_wire_order_with_its_header():
    """The shape of the probed stream (brief §2): EEG, motion and EEG records in one notification."""
    raw = _pkt(
        3,
        _rec(M.TAG_EEG, 9, 2379190, bytes(28)),
        _rec(M.TAG_MOTION, 0, 1780693, bytes(36)),
        _rec(M.TAG_EEG, 10, 2457315, bytes(28)),
    )
    pkt, why = M.tokenise(raw)
    assert why is None and pkt.counter == 3 and pkt.header == raw[2:9]
    assert [(r.tag, r.index, r.tick) for r in pkt.records] == [
        (M.TAG_EEG, 9, 2379190),
        (M.TAG_MOTION, 0, 1780693),
        (M.TAG_EEG, 10, 2457315),
    ]
    assert all(len(r.data) == M.RECORD_SIZE[r.tag] - M.RECORD_HEAD for r in pkt.records)
    assert M.tick_seconds(2379190, 2457315) == 1 / 128  # one EEG record period: 78 125 ticks


def test_the_three_stored_tags_tokenise_and_stay_raw():
    """0x11, 0x34 and 0x35 are stored as received (brief §6.5): each must tokenise at its own size."""
    recs = [_rec(tag, 1, 2, bytes(range(M.RECORD_SIZE[tag] - M.RECORD_HEAD))) for tag in (M.TAG_11, M.TAG_34, M.TAG_35)]
    pkt, why = M.tokenise(_pkt(1, *recs))
    assert why is None
    assert [len(r.data) for r in pkt.records] == [28, 30, 40]


def test_eeg_samples_are_two_samples_of_eight_channels_sample_after_sample():
    vals = list(range(100, 116))
    pkt, _ = M.tokenise(_pkt(1, _rec(M.TAG_EEG, 0, 0, _pack(vals, 14))))
    assert M.eeg_samples(pkt.records[0]) == [tuple(range(100, 108)), tuple(range(108, 116))]
    assert M.eeg_samples(M.Record(M.TAG_OPTICS, 0, 0, bytes(40))) is None
    assert len(M.EEG_ELECTRODES) == 4


def test_battery_is_the_first_u16_over_256_and_only_from_a_whole_0x88_record():
    data = (0x4080).to_bytes(2, "little") + bytes(M.RECORD_SIZE[M.TAG_BATTERY] - M.RECORD_HEAD - 2)
    assert M.battery_pct(M.Record(M.TAG_BATTERY, 0, 0, data)) == 64.5
    assert M.battery_pct(M.Record(M.TAG_BATTERY, 0, 0, data[:-1])) is None
    assert M.battery_pct(M.Record(M.TAG_53, 0, 0, data)) is None


def test_frame_counter_reads_a_trusted_header_only():
    good = _pkt(42, _rec(M.TAG_EEG, 0, 0, bytes(28)))
    assert M.frame_counter(good) == 42
    assert M.frame_counter(_pkt(43, bytes([0x99]) + bytes(5))) == 43  # a record fault keeps the counter
    assert M.frame_counter(good[:8]) is None
    assert M.frame_counter(bytes([good[0] + 1]) + good[1:]) is None


def test_tick_clock_unwraps_forward_across_the_wrap_and_steps_back_a_little():
    c = M.TickClock()
    assert c.ns_now is None
    top = M.WRAP_NS // 100  # the last whole tick below the fold
    assert c.feed(top) == top * 100
    assert c.feed(5) == M.WRAP_NS + 500  # forward across the fold
    assert c.feed(1) == M.WRAP_NS + 100  # a slightly older record steps back, never forward a fold
    ns = c.feed(78126)
    assert ns == M.WRAP_NS + 78126 * 100 and type(ns) is int


def test_the_fold_is_2_to_the_28_ns_on_recorded_tick_pairs():
    """The LITERAL modulus beside three consecutive-record tick pairs from one recorded session.

    Population: 632 s of one Muse S Athena session, 2779 EEG folds. 1567 imply 2 684 355 ticks and 1212
    imply 2 684 354, a share of 0.564, which is the fraction of 2^28/100. A 2^24 fold reads each pair as
    a step back of 0.26 s. Each pair is one EEG record (78 125 ticks) apart; the last pair carries the
    tick one fold above the modulus."""
    assert M.WRAP_NS == 268_435_456 and M.NS_PER_TICK == 100
    for prev, cur in ((2_746_625, 140_395), (2_952_895, 346_666), (112_291, 2_874_770)):
        c = M.TickClock()
        c.feed(prev)
        assert abs(c.feed(cur) - prev * 100 - 7_812_500) < 100, (prev, cur)
        assert abs(M.tick_seconds(prev, cur) - 1 / 128) < 1e-7


def test_a_command_is_length_then_ascii_then_a_line_feed():
    assert M.command("dc001") == b"\x06dc001\n"
    assert M.command("h") == b"\x02h\n"


def test_the_start_sequence_carries_the_preset_and_the_stop_halts():
    seq = M.start_sequence("p1045")
    assert seq == ("h", "v6", "s", "h", "p1045", "s", "dc001", "dc001", "L1")
    assert M.STOP_SEQUENCE == ("s", "h")


def _frag(text):
    return bytes([len(text)]) + text.encode()


def test_control_replies_join_fragments_until_the_braces_balance():
    r = M.ControlReplies()
    assert r.feed(_frag('{"bp":7')) == []
    assert r.feed(_frag('2.5,"x":{"y":1}}')) == [{"bp": 72.5, "x": {"y": 1}}]


def test_control_replies_split_two_in_one_fragment_and_drop_text_outside():
    r = M.ControlReplies()
    assert r.feed(_frag('ab{"a":1}cd{"b":2}{"c"')) == [{"a": 1}, {"b": 2}]
    assert r.feed(_frag(":3}")) == [{"c": 3}]


def test_control_replies_keep_an_unparsable_reply_as_text_and_ignore_an_empty_fragment():
    r = M.ControlReplies()
    assert r.feed(b"") == []
    assert r.feed(_frag("{rc:0}")) == ["{rc:0}"]
    assert r.feed(bytes([9]) + b"}{") == []  # length byte past the end: only the bytes present count
    assert r.feed(_frag('"k":1}')) == [{"k": 1}]


def test_synthetic_eeg_fields_round_trip_in_wire_order():
    vals = [0, 1, 8191, 8192, 16383, 5, 6, 7, 100, 200, 300, 400, 16000, 2, 3, 4]
    pkt, why = M.tokenise(_pkt(7, _rec(M.TAG_EEG, 250, 0xABCDEF, _pack(vals, 14))))
    assert why is None
    r = pkt.records[0]
    assert (r.index, r.tick) == (250, 0xABCDEF) and M.eeg_fields(r) == vals


def test_synthetic_optics_round_trip():
    vals = [(i * 65537 + 3) % (1 << 20) for i in range(16)]
    pkt, _ = M.tokenise(_pkt(1, _rec(M.TAG_OPTICS, 0, 1, _pack(vals, 20))))
    assert M.optics(pkt.records[0]) == vals


def test_synthetic_optics4_round_trip_is_three_samples_of_four_channels_sample_major():
    s = [(1, 2, 3, 4), (0xFFFFF, 0, 7, 8), (9, 10, 11, (1 << 20) - 2)]
    pkt, _ = M.tokenise(_pkt(1, _rec(M.TAG_34, 0, 1, _pack([v for t in s for v in t], 20))))
    assert M.optics4(pkt.records[0]) == s
    assert (M.OPTICS4_CHANNELS, M.OPTICS4_SAMPLES, M.OPTICS4_HZ) == (4, 3, 64.0)
    assert len(M.OPTICS4_LABELS) == 4 and "ambient" not in M.OPTICS4_LABELS


def test_optics4_refuses_another_tag_and_a_wrong_size():
    assert M.optics4(M.Record(M.TAG_EEG, 0, 0, bytes(30))) is None
    assert M.optics4(M.Record(M.TAG_34, 0, 0, bytes(29))) is None
    assert M.optics4(M.Record(M.TAG_34, 0, 0, bytes(31))) is None


def test_synthetic_motion_round_trip_is_signed_and_sample_major():
    s = [(1, -1, 32767, -32768, 100, -100), (2, -2, 0, 0, 200, -200), (3, -3, 5, -5, 300, -300)]
    pkt, _ = M.tokenise(_pkt(1, _rec(M.TAG_MOTION, 0, 1, _pack([v for t in s for v in t], 16))))
    assert M.motion(pkt.records[0]) == s


def test_unresolved_records_stay_raw():
    pkt, _ = M.tokenise(_pkt(1, _rec(M.TAG_53, 4, 9, bytes(range(24))), _rec(M.TAG_88, 5, 9, bytes(range(20)))))
    assert [r.data for r in pkt.records] == [bytes(range(24)), bytes(range(20))]


def test_an_unpacker_refuses_another_tag_and_a_wrong_size():
    eeg = M.Record(M.TAG_EEG, 0, 0, bytes(28))
    assert M.optics(eeg) is None and M.motion(eeg) is None
    assert M.eeg_fields(M.Record(M.TAG_OPTICS, 0, 0, bytes(40))) is None
    assert M.eeg_fields(M.Record(M.TAG_EEG, 0, 0, bytes(27))) is None
    assert M.optics(M.Record(M.TAG_OPTICS, 0, 0, bytes(39))) is None
    assert M.motion(M.Record(M.TAG_MOTION, 0, 0, bytes(35))) is None


def test_a_malformed_packet_is_refused_with_a_named_reason_and_yields_nothing():
    good = _pkt(1, _rec(M.TAG_EEG, 0, 0, bytes(28)))
    assert M.tokenise(good[:8]) == (None, "short")
    assert M.tokenise(bytes([good[0] + 1]) + good[1:]) == (None, "length-byte")
    assert M.tokenise(_pkt(1, bytes([0x99]) + bytes(32))) == (None, "unknown-tag")
    assert M.tokenise(_pkt(1, _rec(M.TAG_EEG, 0, 0, bytes(27)))) == (None, "truncated-record")
    assert M.tokenise(_pkt(1)) == (None, "no-record")
    # the refusal of a later record refuses the whole packet: a half-read packet is not a packet
    assert M.tokenise(_pkt(1, _rec(M.TAG_EEG, 0, 0, bytes(28)), bytes([0x99]) + bytes(10))) == (None, "unknown-tag")


def test_lost_between_counts_a_gap_and_wraps():
    assert M.lost_between(None, 17) == 0
    assert M.lost_between(4, 5) == 0
    assert M.lost_between(4, 8) == 3
    assert M.lost_between(255, 0) == 0
    assert M.lost_between(250, 3) == 8
    assert M.lost_between(9, 9) == 255  # a repeat is not "nothing lost": the caller must look at the tick


def test_tick_seconds_crosses_one_wrap():
    prev = M.WRAP_NS // 100 - 78125
    assert M.tick_seconds(prev, 0) == (M.WRAP_NS - prev * 100) / 1e9


def test_unpack_lsb_drops_trailing_bits_and_sign_extends():
    assert M.unpack_lsb(bytes([0xFF, 0x01]), 5) == [31, 15, 0]
    assert M.unpack_lsb(bytes([0xFF, 0x7F]), 16, signed=True) == [32767]
    assert M.unpack_lsb(bytes([0x00, 0x80]), 16, signed=True) == [-32768]


def test_tick_clock_reads_half_a_wrap_as_a_step_back_and_less_than_half_as_forward():
    c = M.TickClock()
    c.feed(0)
    assert c.feed(1_342_178) == 134_217_800 - M.WRAP_NS  # just past 2^27 ns forward reads as a step back
    c = M.TickClock()
    c.feed(0)
    assert c.feed(1_342_177) == 134_217_700  # just short of 2^27 ns reads as forward
    c = M.TickClock()
    c.feed(0)
    # -2^25 ticks is -13 * 2^28 + 2^27 ns: EXACTLY half a fold after the modulus, which reads as a step back
    assert c.feed(-(1 << 25)) == -(M.WRAP_NS // 2)


def test_a_tick_just_under_2_to_the_24_is_a_small_negative_time():
    """A record that starts just before a fold carries a negative tick. The steps of one EEG record
    period (78 125 ticks) into it and out of it are both 1/128 s, through the clock and the function."""
    neg = 0x1000000 - 20_000
    ticks = (2_586_230, neg, 58_125)  # 2^28 ns is 2 684 354.56 ticks, so -20 000 is 2 664 354.56
    assert [M.signed_tick(t) for t in (0, 0x7FFFFF, 0x800000, 0xFFFFFF)] == [0, 0x7FFFFF, -0x800000, -1]
    c = M.TickClock()
    got = [c.feed(t) for t in ticks]
    assert got[1] - got[0] == 7_812_456 and got[2] - got[1] == 7_812_500
    assert M.tick_seconds(ticks[0], ticks[1]) == 0.007812456
    assert M.tick_seconds(ticks[1], ticks[2]) == 0.0078125


def test_battery_reads_two_bytes_only():
    n = M.RECORD_SIZE[M.TAG_BATTERY] - M.RECORD_HEAD
    assert M.battery_pct(M.Record(M.TAG_BATTERY, 0, 0, bytes([0x80, 0x40, 0x01]) + bytes(n - 3))) == 64.5


def test_a_packet_of_exactly_the_header_length_has_a_counter():
    assert M.frame_counter(bytes([M.HEADER_LEN, 77]) + bytes(M.HEADER_LEN - 2)) == 77


def test_unpack_lsb_gives_one_field_per_whole_width_and_no_more():
    assert M.unpack_lsb(bytes(range(1, 9)), 8) == list(range(1, 9))


def test_control_replies_read_only_the_bytes_the_length_byte_counts():
    """Bytes past the length byte are padding: they never join the reply."""
    r = M.ControlReplies()
    assert r.feed(bytes([5]) + b'{"a":' + b"zz}") == []
    assert r.feed(_frag("1}")) == [{"a": 1}]


def test_control_replies_decode_as_ascii_and_replace_a_byte_outside_it():
    body = b'{"k":"\xc3\xa9"}'
    assert M.ControlReplies().feed(bytes([len(body)]) + body) == [{"k": "\ufffd\ufffd"}]


# ── the header time across a silence (M1), and torn control replies (M2) ──────────────────────────────

EEG_NS = 7_812_500  # LITERAL: 1/128 s
FOLD_NS = 268_435_456  # LITERAL: 2^28


def _timed(seq, eeg_no, ns, tags=None, header_ns=None):
    """One synthetic packet with a 16-bit counter and a whole header time. `ns` is the true device time."""
    tags = [M.TAG_EEG] if tags is None else tags
    folds = (ns if header_ns is None else header_ns) // FOLD_NS
    tick = ns % FOLD_NS // 100
    body = b"".join(_rec(t, eeg_no % 256, tick, bytes(M.RECORD_SIZE[t] - M.RECORD_HEAD)) for t in tags)
    head = bytes([seq >> 8]) + folds.to_bytes(5, "little") + b"\0"
    raw = bytes([9 + len(body), seq & 255]) + head + body
    pkt, why = M.tokenise(raw)
    assert why is None
    return pkt


BASE_NS = 6_600_000_000 * FOLD_NS + 100_000_000


def _step_over(records, **kw):
    """Device time that the clock gives across `records` EEG periods, all packets between them lost."""
    c = M.TickClock()
    host = kw.pop("host_s", records / 128)
    seq = kw.pop("seq", records)
    a = c.packet(_timed(0, 7, BASE_NS), 50.0)[0]
    b = c.packet(_timed(seq, 7 + records, BASE_NS + records * EEG_NS, **kw), 50.0 + host)[0]
    return b - a


def test_a_silence_with_lost_packets_keeps_its_length():
    """0.1 s was right before. 0.2 s read -0.068 s, 1 s read -0.074 s and 3 s read +0.047 s."""
    for records in (13, 26, 128, 256, 257, 384, 128 * 600):
        assert abs(_step_over(records, seq=max(2, records % 65536)) - records * EEG_NS) < 100, records


def test_the_clock_runs_on_from_the_repaired_time():
    c = M.TickClock()
    t0 = c.packet(_timed(0, 0, BASE_NS), 0.0)[0]
    c.packet(_timed(40, 128, BASE_NS + 128 * EEG_NS), 1.0)
    assert abs(c.ns_now - t0 - 128 * EEG_NS) < 100
    assert abs(c.packet(_timed(41, 129, BASE_NS + 129 * EEG_NS), 1.01)[0] - t0 - 129 * EEG_NS) < 100
    # two breaks in a row: the second one measures from the REPAIRED mark
    for seq, n in ((90, 257), (150, 400)):
        assert abs(c.packet(_timed(seq, n, BASE_NS + n * EEG_NS), n / 128)[0] - t0 - n * EEG_NS) < 100
    # the break is closed: a later header step with no break is not read, though its index agrees
    c.packet(_timed(151, 401, BASE_NS + 401 * EEG_NS), 3.2)
    late = c.packet(_timed(152, 657, BASE_NS + 657 * EEG_NS), 5.2)[0]
    assert abs(late - t0 - 401 * EEG_NS - 120_951_808) < 200


def test_a_stale_header_at_the_stream_start_moves_nothing():
    """The first packets carry an old header time, then the header jumps. The records are one period
    apart, so a clock that trusts the header adds the whole error."""
    # 40 folds (10.7 s) is past the host bound; 4 folds (1.07 s) is inside it, so only the index refuses.
    for seq, records, old in ((1, 1, 40), (3, 5, 40), (3, 5, 4), (3, 5, -4)):
        stale = BASE_NS - old * FOLD_NS
        c = M.TickClock()
        a = c.packet(_timed(0, 0, BASE_NS, header_ns=stale), 0.0)[0]
        b = c.packet(_timed(seq, records, BASE_NS + records * EEG_NS), records / 128)[0]
        assert abs(b - a - records * EEG_NS) < 100, (seq, old)


def test_a_header_step_with_no_counter_break_is_not_read():
    """256 periods agree with the index, so only the unbroken counter refuses this step."""
    assert abs(_step_over(256, seq=1) - 120_951_808) < 100  # 2 s less seven folds: the signed step


def test_a_step_past_one_index_cycle_needs_the_host_clock():
    n = 257 + 128 * 20
    true = n * EEG_NS
    assert abs(_step_over(n, host_s=true / 1e9 + 9.9) - true) < 100
    assert abs(_step_over(n, host_s=true / 1e9 - 9.9) - true) < 100
    assert _step_over(n, host_s=true / 1e9 + 10.1) < FOLD_NS // 2
    assert _step_over(n, host_s=0.0) < FOLD_NS // 2
    back = _step_over(-1536, seq=5, host_s=0.0)  # 12 s BACK with an index that agrees: the host refuses it
    assert abs(back) <= FOLD_NS // 2
    assert abs(_step_over(256, host_s=60.0) - 256 * EEG_NS) < 100  # inside one cycle the index is enough


def test_the_counter_wraps_at_16_bits_with_no_break():
    c = M.TickClock()
    c.packet(_timed(65535, 0, BASE_NS), 0.0)
    a = c.ns_now
    # the header jump agrees with the index, so a false break would add 256 periods
    b = c.packet(_timed(0, 256, BASE_NS + 256 * EEG_NS), 2.0)[0]
    assert abs(b - a - 120_951_808) < 100
    c.packet(_timed(254, 0, BASE_NS + 300 * EEG_NS), 2.4)
    c.packet(_timed(255, 1, BASE_NS + 301 * EEG_NS), 2.4)
    a = c.ns_now
    assert abs(c.packet(_timed(256, 257, BASE_NS + 557 * EEG_NS), 4.4)[0] - a - 120_951_808) < 100
    assert M.packet_seq(_timed(0x1234, 0, BASE_NS)) == 0x1234
    assert M.header_folds(_timed(0, 0, BASE_NS)) == 6_600_000_000


def test_a_repeated_packet_steps_back_and_the_next_one_goes_on():
    c = M.TickClock()
    t0 = c.packet(_timed(0, 0, BASE_NS), 0.0)[0]
    for seq in (1, 2, 1, 2, 3):
        got = c.packet(_timed(seq, seq, BASE_NS + seq * EEG_NS), 0.0)[0]
        assert abs(got - t0 - seq * EEG_NS) < 100


def test_an_old_packet_steps_back_by_its_true_age():
    """20 records is 0.156 s, more than half a fold, so the signed step alone reads it 0.112 s FORWARD."""
    c = M.TickClock()
    t0 = c.packet(_timed(100, 100, BASE_NS), 0.0)[0]
    assert abs(c.packet(_timed(80, 80, BASE_NS - 20 * EEG_NS), 0.0)[0] - t0 + 20 * EEG_NS) < 100
    assert abs(c.packet(_timed(101, 101, BASE_NS + EEG_NS), 0.0)[0] - t0 - EEG_NS) < 100


def test_a_break_waits_for_the_next_eeg_record_and_moves_the_whole_packet():
    c = M.TickClock()
    motion = [M.TAG_MOTION]
    t0 = c.packet(_timed(0, 0, BASE_NS, motion + [M.TAG_EEG]), 0.0)
    assert len(t0) == 2 and t0[0] == t0[1]
    c.packet(_timed(9, 0, BASE_NS + 127 * EEG_NS, motion), 1.0)  # a break, and no EEG record to confirm it
    got = c.packet(_timed(10, 128, BASE_NS + 128 * EEG_NS, motion + [M.TAG_EEG]), 1.0)
    assert [abs(t - t0[0] - 128 * EEG_NS) < 100 for t in got] == [True, True]


def test_a_stream_with_no_eeg_record_keeps_the_signed_step():
    c = M.TickClock()
    a = c.packet(_timed(0, 0, BASE_NS, [M.TAG_MOTION]), 0.0)[0]
    b = c.packet(_timed(5, 1, BASE_NS + EEG_NS, [M.TAG_MOTION]), 0.0)[0]
    d = c.packet(_timed(6, 9, BASE_NS + 2 * EEG_NS), 0.0)[0]  # the first EEG record has nothing to compare
    assert (round((b - a) / EEG_NS), round((d - a) / EEG_NS)) == (1, 2)


def _feed_all(r, text, size=19):
    return [x for i in range(0, len(text), size) for x in r.feed(_frag(text[i : i + size]))]


def test_one_lost_fragment_does_not_hide_the_later_replies():
    whole = [{"rc": n, "ch": [0, 0]} for n in range(500)]
    r = M.ControlReplies()
    assert r.feed(_frag('{"bp":80.4')) == []  # its last fragment is lost
    got = [x for w in whole for x in _feed_all(r, json.dumps(w))]
    assert got == whole and r._buf == ""


def test_the_reply_behind_a_torn_one_comes_out_at_once():
    r = M.ControlReplies()
    assert r.feed(_frag('{"ps":4161,"rc')) == [] and r.feed(_frag('{"ps":4165')) == []
    assert r.feed(_frag("}")) == []  # the odd quote hides this one until a later reply
    r = M.ControlReplies()
    assert r.feed(_frag('{"bp":80.4')) == []
    assert r.feed(_frag('{"ps":4165}')) == [{"ps": 4165}]


def test_a_reply_torn_inside_a_text_or_after_a_comma_comes_free_at_the_limit():
    for torn in ('{"fw":"3.1', '{"rc":0,'):
        r = M.ControlReplies()
        r.feed(_frag(torn))
        got = [x for n in range(200) for x in _feed_all(r, json.dumps({"n": n, "t": "ok"}))]
        assert got == [{"n": n, "t": "ok"} for n in range(200)], torn


def test_a_brace_or_a_quote_inside_a_text_is_text():
    for value in ("a{b", "a}b", '"{', "\\", '\\"}'):
        r = M.ControlReplies()
        assert _feed_all(r, json.dumps({"hn": value}) + '{"rc":0}') == [{"hn": value}, {"rc": 0}]


def test_nested_objects_and_spaces_are_one_reply():
    text = '{"a": {"b": 1}, "c": [{"d": 2},\n {"e": 3}], "f":\t{}}'
    assert _feed_all(M.ControlReplies(), text) == [json.loads(text)]


def test_the_limit_on_an_open_reply_is_512_characters():
    r = M.ControlReplies()
    fill = '{"k":"' + "x" * 506  # 512 characters, still open
    assert _feed_all(r, fill) == [] and len(r._buf) == 512
    assert r.feed(_frag('"}')) == [{"k": "x" * 506}]
    assert _feed_all(r, fill + "x") == [] and r._buf == ""


def _mark(index, header_ns, clock_ns, host_s):
    return M._EegMark(index, header_ns, clock_ns, host_s)


def test_the_folds_lost_are_exact_and_the_host_limit_is_inside():
    a, step = _mark(0, 0, 0, 0.0), 384 * M.EEG_RECORD_NS  # 3 s, and the index 128 confirms it
    assert step == 3_000_000_000
    assert M._folds_lost(a, _mark(128, step, 5, 13.0)) == step - 5  # 10 s from the host: still a witness
    assert M._folds_lost(a, _mark(128, step, 5, 13.5)) == 0
    assert M._folds_lost(a, _mark(129, step, 5, 3.0)) == 0  # the index does not confirm the step


def test_a_torn_reply_between_two_whole_ones_loses_only_itself():
    # `{{`: the first reply lost all but its brace. The replies before and behind it come out in order.
    text = '{"a":1}{{"b":2}'
    assert M.ControlReplies().feed(bytes([len(text)]) + text.encode()) == [{"a": 1}, {"b": 2}]


def test_a_letter_before_a_brace_is_a_torn_reply():
    text = '{"a":X{"b":1}'
    assert M.ControlReplies().feed(bytes([len(text)]) + text.encode()) == [{"b": 1}]
