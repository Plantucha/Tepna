# tepna-capture — tests/test_rec_to_psl.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# The `.REC` → PSL converter. Tests are built from SYNTHESISED containers rather than a captured file so
# they run without the corpus, and because the properties worth pinning are the ones that were learned
# the expensive way against real bytes:
#
#   * the frame BOUNDARY. A 281-byte record is 10 header + 269 payload + 2 trailing, and slicing to the
#     next frame's offset feeds those 2 bytes to the delta decoder, which reads them as a block header
#     that cannot complete and discards all 52 good samples. That failure produced a plausible-looking
#     0.55 s of output from a 283 s recording.
#   * the TIMEBASE. Stamps are UTC; the Clock Contract stores floating LOCAL. Writing UTC through must be
#     declared, not silent, because the wrong answer is a plausible one.
#   * timing comes from `sensor_ns`, never a frame index — cadence varies with stream bandwidth.

import datetime as _dt
import json
import os
import struct

import pytest

import polar_pmd as pmd
import rec_to_psl as r2p
import writers

STAMP = "2026-08-03 12:01:20"
POLAR_EPOCH = _dt.datetime(2000, 1, 1)


def _ns(dt):
    return int((dt - POLAR_EPOCH).total_seconds() * 1e9)


def _header(stamp=STAMP, rate=55, res=22, ch=4):
    """17-byte header, ASCII stamp at 0x11, then a 2-byte field, then the settings TLVs at 0x26."""
    b = bytearray(b"\x00\x2b\x4c\x7c\x3d\x01" + b"\x00" * 7 + b"\x75\xba\x6d\xf9")
    assert len(b) == 0x11, len(b)
    b += stamp.encode("ascii")
    b += b"\x00\x0b"  # the 2-byte field at 0x24
    assert len(b) == 0x26, len(b)
    b += bytes([0x00, 0x01]) + struct.pack("<H", rate)
    b += bytes([0x01, 0x01]) + struct.pack("<H", res)
    b += bytes([0x04, 0x01, ch])
    return bytes(b)


def _acc_frame(ns, n=5, pad=2):
    """An UNCOMPRESSED ACC frame (frame_type 1) plus the trailing bytes a real record carries."""
    body = b"".join(struct.pack("<hhh", 10 + i, 20 + i, 1000 + i) for i in range(n))
    return bytes([pmd.ACC]) + struct.pack("<Q", ns) + b"\x01" + body + b"\xab" * pad


def _build(stamp=STAMP, nframes=3, gap_ms=2400, n=5, pad=2):
    t0 = _dt.datetime.fromisoformat(stamp) + _dt.timedelta(seconds=2)
    out = bytearray(_header(stamp, rate=52, res=16, ch=3))
    for k in range(nframes):
        out += _acc_frame(_ns(t0 + _dt.timedelta(milliseconds=gap_ms * k)), n, pad)
    return bytes(out)


def _write(tmp_path, data, name="ACC.REC"):
    p = tmp_path / name
    p.write_bytes(data)
    return str(p)


# ── header ───────────────────────────────────────────────────────────────────────────────────────────


def test_the_header_declares_the_recording_settings():
    h = r2p.parse_header(_header())
    assert h["stamp_utc"] == STAMP
    assert h["fs"] == 55 and h["resolution_bits"] == 22 and h["channels"] == 4


def test_an_unreadable_stamp_is_none_rather_than_a_guess():
    bad = bytearray(_header())
    bad[0x11 : 0x11 + 4] = b"\xff\xfe\xfd\xfc"
    assert r2p.parse_header(bytes(bad))["stamp_utc"] is None


def test_tlv_parsing_stops_at_the_first_unknown_setting_id():
    """The block is not length-prefixed, so parsing must stop on something it does not recognise rather
    than walk into the sample data and report interleaved ids as values."""
    h = r2p.parse_header(_header() + bytes([0x7F, 0x01, 0x00, 0x00]))
    assert set(h["settings"]) <= {0x00, 0x01, 0x04}


# ── frames ───────────────────────────────────────────────────────────────────────────────────────────


def test_frames_are_found_and_are_all_one_stream(tmp_path):
    res = r2p.convert(_write(tmp_path, _build()), tz_offset_min=0)
    assert res["n_frames"] == 3
    assert res["meas"] == "acc"


def test_no_anchor_means_no_frames_rather_than_a_wild_search():
    """Without a header stamp there is no window to constrain the search, and an unconstrained scan over
    delta-compressed payload matches by chance."""
    assert r2p.find_frames(b"\x02" + b"\x00" * 200, None) == []


def test_frames_outside_the_recording_window_are_rejected(tmp_path):
    data = bytearray(_build(nframes=2))
    data += _acc_frame(_ns(_dt.datetime(2033, 5, 1)))  # a spurious far-future match
    res = r2p.convert(_write(tmp_path, bytes(data)), tz_offset_min=0)
    assert res["n_frames"] == 2, "a timestamp outside the 24 h window must not be accepted"


# ── the boundary, which is the whole point ──────────────────────────────────────────────────────────


def test_the_two_trailing_bytes_do_not_cost_the_frame(tmp_path):
    """With pad=2 the naive slice (to the next frame's offset) hands the decoder 2 extra bytes. Every
    sample must still be recovered — this is the bug that turned 283 s of PPG into 0.55 s."""
    res = r2p.convert(_write(tmp_path, _build(nframes=3, n=5, pad=2)), tz_offset_min=0)
    assert len(res["rows"]) == 15, f"expected 3x5 samples, got {len(res['rows'])}"
    assert not res["warnings"]


def test_a_record_with_no_padding_also_decodes(tmp_path):
    res = r2p.convert(_write(tmp_path, _build(nframes=2, n=4, pad=0)), tz_offset_min=0)
    assert len(res["rows"]) == 8


def test_an_undecodable_frame_is_reported_not_silently_dropped(tmp_path, monkeypatch):
    def boom(*a, **k):
        raise ValueError("frame_type 0x7f not decoded")

    monkeypatch.setattr(r2p.pmd, "decode_frame", boom)
    res = r2p.convert(_write(tmp_path, _build(nframes=2)), tz_offset_min=0)
    assert res["rows"] == []
    assert len(res["warnings"]) == 2 and "not decoded" in res["warnings"][0]


def test_a_frame_that_decodes_to_nothing_counts_as_a_gap(tmp_path, monkeypatch):
    monkeypatch.setattr(r2p.pmd, "decode_frame", lambda *a, **k: (pmd.ACC, []))
    res = r2p.convert(_write(tmp_path, _build(nframes=3)), tz_offset_min=0)
    assert res["rows"] == []
    assert any("treated as gaps" in w for w in res["warnings"])


def test_a_file_with_no_frames_says_so(tmp_path):
    res = r2p.convert(_write(tmp_path, _header()), tz_offset_min=0)
    assert res["rows"] == [] and "no PMD frames" in res["warnings"][0]


# ── timebase ────────────────────────────────────────────────────────────────────────────────────────


def test_the_offset_is_applied_to_every_row(tmp_path):
    """The device stamps UTC; the Clock Contract stores floating LOCAL. The shift happens once, at this
    boundary, or a night lands hours off and looks entirely plausible."""
    utc = r2p.convert(_write(tmp_path, _build()), tz_offset_min=0)
    loc = r2p.convert(_write(tmp_path, _build()), tz_offset_min=-240)
    assert (utc["rows"][0][0] - loc["rows"][0][0]).total_seconds() == 240 * 60
    assert utc["rows"][0][1] == loc["rows"][0][1], "sensor_ns is the device's own and must not shift"


def test_timing_comes_from_sensor_ns_not_from_a_frame_index(tmp_path):
    """Cadence varies with stream bandwidth (PPG ~944 ms, ACC ~2.4 s) because the device batches by
    BYTES. A consumer that assumed even spacing would mis-time every frame after the first."""
    res = r2p.convert(_write(tmp_path, _build(nframes=3, gap_ms=2400)), tz_offset_min=0)
    ns = [row[1] for row in res["rows"]]
    assert ns == sorted(ns)
    assert (ns[-1] - ns[0]) / 1e9 > 4.0, "frames must be placed by their own stamps"


# ── writing + CLI ───────────────────────────────────────────────────────────────────────────────────


def test_the_psl_header_matches_the_stream(tmp_path):
    src = _write(tmp_path, _build())
    res = r2p.convert(src, tz_offset_min=0)
    dest = str(tmp_path / "out.txt")
    n = r2p.write_psl(res, dest)
    lines = open(dest).read().splitlines()
    assert n == 15
    assert lines[0] == r2p.HEADERS[pmd.ACC]
    assert lines[1].count(";") == 4, "timestamp, sensor_ns, then 3 axes"


def test_a_stream_with_no_known_layout_is_REFUSED_not_written_under_a_guess(tmp_path):
    """Replaces `…_still_gets_a_usable_header`, which asserted the old `;v0;v1;v2` fallback and called it
    usable. It is not usable by anything: it only checked the header STARTS WITH "Phone timestamp;sensor
    timestamp", which the guess satisfies while naming no real column after it.

    ⚠️ THIS TEST USED `ppi` AS ITS EXAMPLE, and PPI is now supported — the refusal is what drove the
    layout being added, so its own case graduated. `ecg` is the remaining measurement the frame scan
    accepts (it walks all of `pmd.MEAS_NAME`) that HEADERS does not cover, so the path is still
    reachable for real input rather than only for a hand-built dict. If ECG is ever added here, this
    test must be re-pointed at whatever is left — asserting the refusal of a stream that no longer
    exists would be a gate that cannot fire.

    Refusing costs a re-run once the layout is added. The guess costs a mislabelled file nobody knows to
    distrust."""
    assert set(pmd.MEAS_NAME) - set(r2p.HEADERS) == {pmd.ECG}, (
        "the unsupported set moved — re-point this test at a stream that really has no layout"
    )
    res = {"meas": "ecg", "rows": [(_dt.datetime(2026, 8, 3, 1, 2, 3), 1, (1, 2, 3))]}
    dest = str(tmp_path / "o.txt")
    with pytest.raises(ValueError, match="no PSL layout for stream 'ecg'"):
        r2p.write_psl(res, dest)
    assert not os.path.exists(dest), "a refused conversion must leave no half-written file behind"


# ── PPI: the layout that has to match the LIVE writer, byte for byte ─────────────────────────────────
# PPI is the one stream whose row is not `…;{sensor_ns};{values}`, and getting it wrong is invisible:
# `parseDevicePPI` is POSITIONAL, so a file in PMD wire order (hr first) is read with the sensor clock
# as the interval, every beat falls outside the physiological window, every beat is filtered, and the
# device-PPI lane reports `nDevice: 0` — "the device produced nothing". That is DEEP-AUDIT-V F18, and
# the test that let it through asserted a HEADER STRING.
#
# So the gate here is not a string. `writers.write_ppi` is the LIVE path — the code that produced all
# 107 `*_PPI.txt` in the Polar Sensor Logger corpus — and the offline converter must be
# indistinguishable from it. Two independent writers, one validated against vendor bytes.

_BEAT = (50, 1190, 0, 0b110)  # hr, pp_ms, err_ms, flags: contact + contactSupported
_WHEN = _dt.datetime(2026, 6, 10, 21, 15, 41, 114000)
# Transcribed from a real capture (Polar_H10_02849638_20260610_211534_PPI.txt, first data row). The
# corpus carries only `0;1;1` across all 38k rows, so the flag COLUMNS get adversarial cases below.
_REAL_ROW = "2026-06-10T21:15:41.114;1190;0;0;1;1;50"


def _live_row(tmp_path, when, beat, name="live.txt"):
    """The row the LIVE writer produces for this beat, read back off disk."""
    hr, pp_ms, err_ms, flags = beat
    w = writers.StreamWriter(str(tmp_path / name), "ppi", fsync=False)
    w.write_ppi(when, 0, hr, pp_ms, err_ms, flags)
    w.close()
    return open(tmp_path / name).read().splitlines()[1]


def test_the_offline_PPI_row_is_byte_identical_to_the_LIVE_writer(tmp_path):
    """The property that actually matters: a night recovered off the flash must be indistinguishable
    from the same night streamed. Anything else and the Dexes read two dialects of one format."""
    assert r2p._ppi_row(_WHEN, _BEAT) == _live_row(tmp_path, _WHEN, _BEAT)


def test_the_offline_PPI_row_matches_a_REAL_vendor_row(tmp_path):
    """…and both match a row Polar Sensor Logger itself wrote. This is the end of the chain: agreeing
    with our own live writer would be worth little if the live writer had drifted from the vendor."""
    assert r2p._ppi_row(_WHEN, _BEAT) == _REAL_ROW
    assert _live_row(tmp_path, _WHEN, _BEAT) == _REAL_ROW
    assert r2p.HEADERS[pmd.PPI] == writers.StreamWriter.HEADERS["ppi"], (
        "the offline header must be the live header, not a second copy that can drift"
    )


def test_the_INTERVAL_leads_and_HR_TRAILS_which_is_the_opposite_of_the_wire(tmp_path):
    """F18 itself. PMD sends `(hr, pp, err, flags)`; PSL writes hr LAST. The values here are chosen so
    the two orders cannot be confused: 50 is not a plausible interval and 1190 is not a plausible HR,
    so a wire-order file fails on the numbers, not on a column count."""
    cols = r2p._ppi_row(_WHEN, _BEAT).split(";")
    assert len(cols) == 7
    assert cols[1] == "1190", "column 1 must be the PP interval in ms"
    assert cols[6] == "50", "hr must TRAIL — in wire order this column would hold the flags"
    assert 300 <= int(cols[1]) <= 2000, "…and it must land inside the physiological window"


@pytest.mark.parametrize(
    "flags,expect",
    [
        (0b000, ("0", "0", "0")),  # nothing set
        (0b001, ("1", "0", "0")),  # blocker only — the firmware says this beat is not valid
        (0b010, ("0", "1", "0")),  # contact WITHOUT support declared
        (0b100, ("0", "0", "1")),  # support declared, not in contact — the desk case
        (0b110, ("0", "1", "1")),  # the only combination the real corpus contains
        (0b111, ("1", "1", "1")),
    ],
)
def test_the_flag_BYTE_explodes_into_three_columns_in_bit_order(tmp_path, flags, expect):
    """`blocker;contact;contact` — the vendor's own duplicate naming, which is why the ORDER cannot be
    read off the header and has to be pinned here. bit0 blocker, bit1 skinContact, bit2
    skinContactSupported. Every real row is `0;1;1`, so these are committed adversarial twins: without
    them a swapped bit1/bit2 reproduces the entire corpus."""
    beat = (50, 1190, 0, flags)
    assert tuple(r2p._ppi_row(_WHEN, beat).split(";")[3:6]) == expect
    assert r2p._ppi_row(_WHEN, beat) == _live_row(tmp_path, _WHEN, beat, f"f{flags}.txt")


def test_the_RETURNED_COUNT_is_what_actually_reached_the_FILE(tmp_path):
    """`write_psl` returns `len(res["rows"])` — a CLAIM about what it wrote, made without looking. Every
    other test here wrote a single PPI row, so turning the loop's `continue` into a `break` truncated
    the file to one beat while the return value still said twelve, and nothing noticed (mutate-diff,
    #1149). A count that is computed rather than observed is the §4b family: a report of success about
    something never examined. Assert against the bytes on disk, not against the input length."""
    rows, t = [], _WHEN
    for pp in (1190, 1150, 1210, 1175, 1160):
        rows.append((t, 0, (50, pp, 0, 0b110)))
        t += _dt.timedelta(milliseconds=pp)
    dest = str(tmp_path / "many.txt")
    n = r2p.write_psl({"meas": "ppi", "rows": rows}, dest)
    lines = open(dest).read().splitlines()
    assert n == len(rows) == len(lines) - 1, "the count returned is not the count written"
    assert [ln.split(";")[1] for ln in lines[1:]] == ["1190", "1150", "1210", "1175", "1160"], (
        "every beat must reach the file, in order — a truncation reads exactly like a short recording"
    )


def test_PPI_carries_NO_device_clock_column(tmp_path):
    """Every `sensor_ns` the box has written for PPI is 0 — the frames have no usable device clock — so
    the column is absent rather than present-and-zero. A zero column would be read as a real timebase."""
    res = {"meas": "ppi", "rows": [(_WHEN, 8_400_000_000_000_000_000, _BEAT)]}
    dest = str(tmp_path / "ppi.txt")
    assert r2p.write_psl(res, dest) == 1
    head, row = open(dest).read().splitlines()
    assert "sensor timestamp" not in head
    assert "8400000000000000000" not in row, "the device clock leaked into the row"
    assert row == _REAL_ROW


def test_a_known_stream_still_converts(tmp_path):
    """The control — refusing the unknown must not break the four layouts that ARE verified."""
    res = {"meas": "acc", "rows": [(_dt.datetime(2026, 8, 3, 1, 2, 3), 1, (1, 2, 3))]}
    dest = str(tmp_path / "acc.txt")
    assert r2p.write_psl(res, dest) == 1
    assert open(dest).read().splitlines()[0] == r2p.HEADERS[pmd.ACC]


def test_main_writes_the_file_and_declares_the_timebase(tmp_path, capsys):
    src = _write(tmp_path, _build())
    out = str(tmp_path / "converted.txt")
    assert r2p.main([src, "-o", out, "--tz-offset-min", "-240"]) == 0
    printed = capsys.readouterr().out
    assert "local civil" in printed, "the timebase actually written must be stated"
    assert "delivered_fs" in printed
    assert open(out).read().count("\n") == 16


def test_the_offset_has_no_default_so_utc_is_never_written_unasked(tmp_path, capsys):
    """A `.REC` holds only UTC and the first PSL column is floating local time. A default would shift
    a night by the zone offset with no word from the caller, so both entry points refuse."""
    rec = _write(tmp_path, _build())
    out = tmp_path / "o.txt"
    with pytest.raises(SystemExit) as e:
        r2p.main([rec, "-o", str(out)])
    assert e.value.code == 2
    assert "--tz-offset-min" in capsys.readouterr().err
    assert not out.exists(), "a refused run writes no rows"
    with pytest.raises(TypeError, match="tz_offset_min"):
        r2p.convert(rec)


def test_main_declares_utc_when_the_caller_states_zero(tmp_path, capsys):
    assert r2p.main([_write(tmp_path, _build()), "-o", str(tmp_path / "o.txt"), "--tz-offset-min", "0"]) == 0
    assert "UTC (device stamps, unshifted)" in capsys.readouterr().out


def test_main_writes_a_report_when_asked(tmp_path, capsys):
    rp = str(tmp_path / "r.json")
    r2p.main([_write(tmp_path, _build()), "-o", str(tmp_path / "o.txt"), "--json", rp, "--tz-offset-min", "0"])
    capsys.readouterr()
    import json

    assert json.load(open(rp))["n_samples"] == 15


def test_main_exits_nonzero_when_nothing_decoded(tmp_path, capsys):
    assert r2p.main([_write(tmp_path, _header()), "-o", str(tmp_path / "o.txt"), "--tz-offset-min", "0"]) == 1
    capsys.readouterr()


def test_a_tlv_truncated_mid_value_stops_rather_than_reading_past_the_end():
    """A count that promises more bytes than the header holds must not walk off the end."""
    h = r2p.parse_header(_header()[:0x26] + bytes([0x00, 0x04, 0x37]))  # says 4 values, supplies 1
    assert h["settings"].get(0x00) in ([], [0x37], None) or len(h["settings"][0x00]) < 4


def test_a_stamp_that_parses_as_text_but_not_as_a_date_yields_no_anchor(tmp_path):
    """`fromisoformat` is the only validator; 19 printable bytes that are not a date must degrade to
    "no frames" rather than raise."""
    bad = bytearray(_build())
    bad[0x11 : 0x11 + 19] = b"not-a-date---------"
    res = r2p.convert(_write(tmp_path, bytes(bad)), tz_offset_min=0)
    assert res["n_frames"] == 0 and "no PMD frames" in res["warnings"][0]


def test_convert_on_a_file_whose_stamp_is_unreadable_bytes(tmp_path):
    """Not the same path as an unparseable DATE: here `stamp_utc` is None, so the anchor block is
    skipped entirely rather than raising inside it."""
    bad = bytearray(_build())
    bad[0x11 : 0x11 + 6] = b"\xff\xfe\xfd\xfc\xfb\xfa"
    res = r2p.convert(_write(tmp_path, bytes(bad)), tz_offset_min=0)
    assert res["header"]["stamp_utc"] is None
    assert res["n_frames"] == 0


# ── _first_setting: the typed replacement for `(tlv.get(k) or [None])[0]` ──────────────────────
#
# The idiom it replaces read as "first value, else None" and could not be typed: `[None]` is a
# `list[None]`, not the `list[int]` a settings map holds. These pin the behaviour that had to be
# preserved exactly across that swap — including the present-but-EMPTY case, which is the one a
# careless rewrite gets wrong (`vals[0]` on `[]` raises; the old `or` treated `[]` as absent).


def test_first_setting_returns_the_first_value():
    assert r2p._first_setting([176, 2, 22]) == 176


def test_first_setting_returns_none_when_absent():
    # dict.get miss — the common path for a setting the recording never carried.
    assert r2p._first_setting(None) is None


def test_first_setting_treats_present_but_empty_as_absent():
    # The old `(tlv.get(k) or [None])[0]` relied on `[]` being falsy. Indexing directly would
    # raise IndexError here, so this is the case that proves the swap kept the contract.
    assert r2p._first_setting([]) is None


def test_first_setting_keeps_a_falsy_first_value():
    # `0` is a legitimate setting value and must NOT be confused with absence — the `or` in the
    # old idiom guarded the LIST, never its contents, and that distinction has to survive.
    assert r2p._first_setting([0, 9]) == 0


# ── KNOWN ANSWERS: a test that compares two runs cancels the sign (Tern batch 15, R1-R3 and R6) ─────
# Every expected value below is computed by hand from the container, never by calling the code under
# test. `_build` puts frame k at STAMP + 2 s + 2.4 s * k, and a frame's stamp is its LAST sample.


def _gyro_frame(ns, vals):
    """An UNCOMPRESSED GYRO frame (frame_type 0), int16 x, y, z per sample, no trailing bytes."""
    body = b"".join(struct.pack("<hhh", *v) for v in vals)
    return bytes([pmd.GYRO]) + struct.pack("<Q", ns) + b"\x00" + body


def test_R1_every_row_is_stamped_from_the_device_clock_in_2026_with_the_shift_added(tmp_path):
    res = r2p.convert(_write(tmp_path, _build(nframes=1)), tz_offset_min=0)
    stamps = [r[0] for r in res["rows"]]
    assert stamps[-1] == _dt.datetime(2026, 8, 3, 12, 1, 22), "the last sample IS the frame stamp"
    assert stamps[0] == _dt.datetime(2026, 8, 3, 12, 1, 21, 923077), "four 1/52 s steps earlier"
    assert res["rows"][0][1] == 839073681923076923, "the device's own nanoseconds, exactly"
    shifted = r2p.convert(_write(tmp_path, _build(nframes=1), "S.REC"), tz_offset_min=-240)
    assert shifted["rows"][-1][0] == _dt.datetime(2026, 8, 3, 8, 1, 22), "the offset is ADDED, minus four hours"
    assert shifted["rows"][-1][1] == 839073682000000000


def test_R3_the_header_rate_sets_the_sample_spacing_and_the_stream_default_is_only_a_fallback(tmp_path):
    ns = [r[1] for r in r2p.convert(_write(tmp_path, _build(nframes=1)), tz_offset_min=0)["rows"]]
    assert [b - a for a, b in zip(ns, ns[1:])] == [19230769, 19230770, 19230769, 19230769], (
        "1/52 s, not the ACC default"
    )
    # a header with no rate falls back to the stream's own nominal rate
    bare = bytearray(_build(nframes=1))
    bare[0x26:0x2A] = bytes([0x7F, 0x00, 0x00, 0x00])  # the rate TLV becomes an unknown id, so none is read
    res = r2p.convert(_write(tmp_path, bytes(bare), "B.REC"), tz_offset_min=0)
    assert res["header"]["fs"] is None
    nom = pmd.SAMPLE_HZ[pmd.ACC]
    got = [r[1] for r in res["rows"]]
    assert got[-1] - got[0] == round(4 * 1e9 / nom) and nom != 52


def test_R2_the_spacing_of_a_frame_follows_the_previous_frame_stamp(tmp_path):
    """Two frames 97.5 ms apart with five samples each: the device's own step is 19.5 ms, inside 10 % of
    the nominal 19.23 ms, so the second frame is back-timed by 19.5 ms and not by the nominal step."""
    t0 = _dt.datetime.fromisoformat(STAMP) + _dt.timedelta(seconds=2)
    data = _header(rate=52, res=16, ch=3) + _acc_frame(_ns(t0)) + _acc_frame(_ns(t0) + 97_500_000)
    rows = r2p.convert(_write(tmp_path, data), tz_offset_min=0)["rows"]
    second = [r[1] for r in rows[5:]]
    assert [b - a for a, b in zip(second, second[1:])] == [19_500_000] * 4
    first = [r[1] for r in rows[:5]]
    assert first[-1] - first[0] == 76_923_077, "the first frame has no predecessor and uses the nominal step"


def test_R2_the_gyro_scale_comes_from_the_header_range_and_resolution(tmp_path):
    hdr = _header(rate=52, res=16, ch=3) + bytes([0x02, 0x01]) + struct.pack("<H", 500)
    t0 = _dt.datetime.fromisoformat(STAMP) + _dt.timedelta(seconds=2)
    data = hdr + _gyro_frame(_ns(t0), [(16384, -16384, 1)] * 5)
    res = r2p.convert(_write(tmp_path, data, "G.REC"), tz_offset_min=0)
    assert res["meas"] == "gyro"
    assert res["rows"][0][2] == (250.0, -250.0, 500 / 32768), "500 dps over 2^15 counts, per axis"
    # no range setting: the stream's own default range applies
    res2 = r2p.convert(
        _write(tmp_path, _header(rate=52, res=16, ch=3) + _gyro_frame(_ns(t0), [(16384, 0, 0)] * 5), "G2.REC"),
        tz_offset_min=0,
    )
    assert res2["rows"][0][2][0] == 2000 * 16384 / 32768


def test_R2b_the_report_names_the_FACTOR_and_WHERE_IT_CAME_FROM(tmp_path):
    """This tool is how a stored `.rec` becomes PSL rows, so it is where a later byte-diff reads our
    rule and the range it used. The factor alone cannot say whether the device reported that range."""
    t0 = _dt.datetime.fromisoformat(STAMP) + _dt.timedelta(seconds=2)
    hdr = _header(rate=52, res=16, ch=3) + bytes([0x02, 0x01]) + struct.pack("<H", 500)
    res = r2p.convert(_write(tmp_path, hdr + _gyro_frame(_ns(t0), [(16384, 0, 0)] * 5), "G3.REC"), tz_offset_min=0)
    assert res["scale"] == 500 / 32768
    assert res["scale_source"] == "device-reported: range=500 dps, resolution=16 bits"
    bare = _header(rate=52, res=16, ch=3) + _gyro_frame(_ns(t0), [(16384, 0, 0)] * 5)
    res2 = r2p.convert(_write(tmp_path, bare, "G4.REC"), tz_offset_min=0)
    assert res2["scale"] == 2000 / 32768
    assert "fixed table for range" in res2["scale_source"], res2["scale_source"]


def _decoder_spy(monkeypatch, *, refusals=0, samples=()):
    """Record every `decode_frame` call `convert` makes, and answer as the test asks.

    THE CALL LIST IS THE OBSERVABLE. `convert` hands the decoder a host stamp it then drops, and the
    sweep over trailing bytes shows up nowhere in the rows, so the only honest place to pin either is
    the boundary where they leave this function."""
    seen = []

    def fake(payload, arrival, fs=None, prev_last_ns=None, scale=None):
        seen.append({"len": len(payload), "arrival": arrival, "fs": fs, "prev": prev_last_ns, "scale": scale})
        if len(seen) <= refusals:
            raise ValueError("planted refusal")
        return pmd.ACC, list(samples)

    monkeypatch.setattr(r2p.pmd, "decode_frame", fake)
    return seen


def test_R2c_the_FRAMES_OWN_STAMP_and_the_FALLBACK_RATE_reach_the_decoder(tmp_path, monkeypatch):
    """A `.rec` has no host clock: the device recorded it alone. So the stamp the decoder gets is the
    frame's own device time, shifted into the zone the caller named, and a header that states no rate
    falls back to the stream's nominal one rather than to no rate at all."""
    t0 = _dt.datetime.fromisoformat(STAMP) + _dt.timedelta(seconds=2)
    ns = _ns(t0)
    data = _header(rate=0, res=16, ch=3) + _acc_frame(ns)
    seen = _decoder_spy(monkeypatch)
    r2p.convert(_write(tmp_path, data, "A1.REC"), tz_offset_min=90)
    assert len(seen) == 1, seen
    assert seen[0]["arrival"] == POLAR_EPOCH + _dt.timedelta(microseconds=ns / 1000) + _dt.timedelta(minutes=90)
    assert seen[0]["fs"] == pmd.SAMPLE_HZ[pmd.ACC], "no rate in the header → the stream's nominal rate"
    assert seen[0]["scale"] == 1.0, "ACC is native mg and must reach the decoder unscaled"


@pytest.mark.parametrize("compressed, trims", [(True, [0, 1, 2, 3]), (False, [0, 2])])
def test_R2d_the_RECORD_BOUNDARY_SWEEP_tries_every_trim_in_order(tmp_path, monkeypatch, compressed, trims):
    """A record is longer than its frame. The natural boundary goes first. A compressed frame then gives one
    byte at a time: a sweep that skipped a trim would read a real record as a refusal, and the warning
    would blame the data. An uncompressed frame gets only the two measured lengths, because one length of
    a full sweep always fits whole samples."""
    data = _delta_file(_delta_acc_frame(_ns(_T0), pad=2)) if compressed else _build(nframes=1)
    seen = _decoder_spy(monkeypatch, refusals=9)
    out = r2p.convert(_write(tmp_path, data, "A2.REC"), tz_offset_min=0)
    widest = seen[0]["len"]
    assert [widest - c["len"] for c in seen] == trims
    assert out["rows"] == [] and len(out["warnings"]) == 1
    assert "planted refusal" in out["warnings"][0], out["warnings"]


def test_R2e_EVERY_frame_that_decoded_to_nothing_is_counted_and_never_just_one(tmp_path, monkeypatch):
    """A part-decoded frame is a gap, so the count is what a reader needs. A counter that latched at one
    would report three lost frames as one, and the night would read as nearly whole."""
    data = _build(nframes=3)
    seen = _decoder_spy(monkeypatch, samples=())
    out = r2p.convert(_write(tmp_path, data, "A3.REC"), tz_offset_min=0)
    assert len(seen) == 3, seen
    assert out["rows"] == []
    assert out["warnings"] == ["3 frame(s) decoded to nothing (treated as gaps, not filled)"]


def test_R6_the_written_rows_carry_the_decoded_values_as_text_in_psl_column_order(tmp_path):
    res = r2p.convert(_write(tmp_path, _build(nframes=1)), tz_offset_min=0)
    dest = str(tmp_path / "o.txt")
    r2p.write_psl(res, dest)
    lines = open(dest).read().splitlines()
    assert lines[1] == "2026-08-03T12:01:21.923;839073681923076923;10;20;1000"
    assert lines[5] == "2026-08-03T12:01:22.000;839073682000000000;14;24;1004"
    # a scaled (float) value keeps the six digits of the live writer; no range setting means the default 2000 dps
    t0 = _dt.datetime.fromisoformat(STAMP) + _dt.timedelta(seconds=2)
    g = r2p.convert(
        _write(tmp_path, _header(rate=52, res=16, ch=3) + _gyro_frame(_ns(t0), [(16384, -16384, 1)] * 5), "G.REC"),
        tz_offset_min=0,
    )
    gd = str(tmp_path / "g.txt")
    r2p.write_psl(g, gd)
    assert open(gd).read().splitlines()[1].endswith(";1000;-1000;0.0610352")


def test_a_raw_count_keeps_each_digit(tmp_path):
    """A PPG count is an integer of up to 22 bits. The six digits of a scaled value would round it."""
    dest = str(tmp_path / "p.txt")
    t = _dt.datetime(2026, 8, 3, 12, 1, 22)
    assert r2p.write_psl({"meas": "ppg", "rows": [(t, 5_000_000_000, (1234567, -2097151, 7, 0))]}, dest) == 1
    assert open(dest).read().splitlines()[1].endswith(";5000000000;1234567;-2097151;7;0")


def test_a_stream_name_that_is_no_text_is_refused_like_an_unknown_one(tmp_path):
    with pytest.raises(ValueError, match="no PSL layout"):
        r2p.write_psl({"meas": ["mag"], "rows": []}, str(tmp_path / "x.txt"))


def test_a_magnetometer_keeps_its_fractions_and_reads_like_the_live_file(tmp_path):
    """Audit 6 row 7: whole numbers left 0 and ±1 of a field in gauss. The same values go through the
    live writer, so the two files cannot part again."""
    vals = (0.4321987, -0.25, 1e-5)
    t = _dt.datetime(2026, 8, 3, 12, 1, 22)
    dest = str(tmp_path / "m.txt")
    assert r2p.write_psl({"meas": "mag", "rows": [(t, 5_000_000_000, vals)]}, dest) == 1
    offline = open(dest).read().splitlines()[1]
    assert offline.endswith(";5000000000;0.432199;-0.25;1e-05")
    w = writers.StreamWriter(str(tmp_path / "live_MAG.txt"), "mag", fsync=False)
    w.write_mag(t, 5_000_000_000, 5000.0, *vals)
    w.close()
    assert open(w.path).read().splitlines()[1] == offline


def _delta_acc_frame(ns, count=4, pad=0, cut=0, keep=None):
    """A COMPRESSED ACC frame (frame_type 0x81): one 3 x 16-bit reference sample, then ONE block of
    `count` samples with 8-bit deltas, then `pad` stray 0xab bytes. `cut` drops that many bytes off the
    end of the block, which makes the block shorter than its own header says. `keep` keeps only that many
    payload bytes, so a value under 6 cuts the reference sample itself. Decodes to 1 + count samples."""
    ref = struct.pack("<hhh", 100, 200, 300)
    block = bytes([8, count]) + bytes([1, 2, 3] * count)
    payload = ref + block
    if cut:
        payload = payload[:-cut]
    if keep is not None:
        payload = payload[:keep]
    return bytes([pmd.ACC]) + struct.pack("<Q", ns) + b"\x81" + payload + b"\xab" * pad


def _delta_file(*frames):
    return _header(rate=52, res=16, ch=3) + b"".join(frames)


_T0 = _dt.datetime.fromisoformat(STAMP) + _dt.timedelta(seconds=2)


@pytest.mark.parametrize("pad", [0, 1, 2, 3, 4])
def test_R4_a_delta_frame_with_up_to_four_stray_trailing_bytes_still_decodes_whole(tmp_path, pad):
    """Stray bytes after a delta block read as a second block header, which the decoder refuses; the
    converter then trims one byte at a time. Four stray bytes need three trims and leave one, which is
    too short to be a header. Each frame is 5 samples; 0xab (171) is a delta size past the 16-bit reference."""
    data = _delta_file(_delta_acc_frame(_ns(_T0), pad=pad), _delta_acc_frame(_ns(_T0) + 100_000_000, pad=pad))
    res = r2p.convert(_write(tmp_path, data), tz_offset_min=0)
    assert len(res["rows"]) == 10
    assert res["warnings"] == []


def test_R4_five_stray_trailing_bytes_are_one_more_than_the_trims_can_remove_and_say_so(tmp_path):
    data = _delta_file(_delta_acc_frame(_ns(_T0)), _delta_acc_frame(_ns(_T0) + 100_000_000, pad=5))
    res = r2p.convert(_write(tmp_path, data), tz_offset_min=0)
    assert len(res["rows"]) == 5, "the first frame only: the padded frame is a gap, not a guess"
    assert len(res["warnings"]) == 1
    assert res["warnings"][0].startswith("frame 1 @0x")


def test_R5_a_frame_cut_inside_its_reference_sample_is_counted_as_a_gap_and_the_next_keeps_nominal_spacing(tmp_path):
    """Frame B keeps 3 of its 6 reference bytes. The decoder returns no samples and no error, and the
    converter counts a gap. Frame C then has NO good predecessor but A. C stamps 99 ms after B, which would
    give a 19.8 ms step (inside 10 % of nominal 19.23 ms) if B had been kept as the predecessor, and the
    nominal 19.23 ms step when the previous GOOD frame, A, is the predecessor."""
    a = _ns(_T0)
    data = _delta_file(
        _delta_acc_frame(a),
        _delta_acc_frame(a + 2_400_000_000, keep=3),
        _delta_acc_frame(a + 2_499_000_000),
    )
    res = r2p.convert(_write(tmp_path, data), tz_offset_min=0)
    assert len(res["rows"]) == 10, "frames A and C, five samples each"
    assert res["warnings"] == ["1 frame(s) decoded to nothing (treated as gaps, not filled)"]
    c = [r[1] for r in res["rows"][5:]]
    assert c[-1] - c[0] == 76_923_077, "back-timed by the nominal step, not by the 19.8 ms the gap implies"


def test_R5_a_block_shorter_than_its_header_says_is_named_by_frame_and_offset_not_counted_as_nothing(tmp_path):
    data = _delta_file(_delta_acc_frame(_ns(_T0)), _delta_acc_frame(_ns(_T0) + 100_000_000, cut=3))
    res = r2p.convert(_write(tmp_path, data), tz_offset_min=0)
    assert len(res["rows"]) == 5
    assert len(res["warnings"]) == 1
    assert res["warnings"][0].startswith("frame 1 @0x")
    assert "truncated" in res["warnings"][0]


def test_R7_main_reports_the_span_and_the_delivered_rate_of_the_rows_it_wrote(tmp_path, capsys):
    """Three 5-sample frames 2.4 s apart: the first row sits 76.923 ms before the first frame stamp, so
    the span is 4.8 + 0.076923 = 4.88 s over 14 intervals = 2.87 Hz."""
    rec = _write(tmp_path, _build(nframes=3))
    assert r2p.main([rec, "--tz-offset-min", "0"]) == 0
    rep = json.loads(capsys.readouterr().out)
    assert rep["n_samples"] == 15
    assert rep["span_sec"] == 4.88
    assert rep["delivered_fs"] == 2.87
    assert rep["first_row"] == "2026-08-03T12:01:21.923077"
    assert rep["last_row"] == "2026-08-03T12:01:26.800000"


def test_R7_a_single_row_has_a_zero_span_and_no_delivered_rate_rather_than_a_division(tmp_path, capsys):
    data = _header(rate=52, res=16, ch=3) + _acc_frame(_ns(_T0), n=1)
    assert r2p.main([_write(tmp_path, data), "--tz-offset-min", "0"]) == 0
    rep = json.loads(capsys.readouterr().out)
    assert rep["n_samples"] == 1
    assert rep["span_sec"] == 0.0
    assert rep["delivered_fs"] is None


def test_R8_the_default_output_sits_beside_the_rec_with_a_txt_suffix_and_an_explicit_out_wins(tmp_path, capsys):
    rec = _write(tmp_path, _build(nframes=1), "night.v2.REC")
    assert r2p.main([rec, "--tz-offset-min", "0"]) == 0
    rep = json.loads(capsys.readouterr().out)
    stamp = rep["first_row"][:19].replace("-", "").replace("T", "").replace(":", "")
    assert rep["out"] == str(tmp_path / f"night.v2_{stamp}_ACC.txt")
    assert os.path.exists(rep["out"])
    other = str(tmp_path / "chosen.psl")
    assert r2p.main([rec, "--out", other, "--tz-offset-min", "0"]) == 0
    assert json.loads(capsys.readouterr().out)["out"] == other
    assert os.path.exists(other)


def test_R8_a_rec_with_no_rows_reports_no_output_and_exits_one(tmp_path, capsys):
    assert r2p.main([_write(tmp_path, b"\x00" * 64), "--tz-offset-min", "0"]) == 1
    rep = json.loads(capsys.readouterr().out)
    assert rep["out"] is None
    assert rep["n_samples"] == 0
    assert "span_sec" not in rep
    assert not os.path.exists(str(tmp_path / "ACC.txt"))


def _tlv_header(count, sid=0x00):
    return _header()[: r2p.TLV_AT] + bytes([sid, count]) + struct.pack("<H", 52) * count


def test_T_a_header_block_is_read_for_a_count_of_one_to_eight_and_refused_at_zero_and_nine():
    assert r2p.parse_header(_tlv_header(8))["settings"] == {0x00: [52] * 8}
    assert r2p.parse_header(_tlv_header(1))["settings"] == {0x00: [52]}
    assert r2p.parse_header(_tlv_header(9))["settings"] == {}, "past the eight-value bound the block is not a setting"
    assert r2p.parse_header(_tlv_header(0))["settings"] == {}, "a zero count is a stop, not an empty setting"
    assert r2p.parse_header(_tlv_header(0))["fs"] is None


def test_WXT13_the_default_name_carries_the_start_anchor_and_an_unanchored_out_is_named(tmp_path, capsys):
    """Shrike 859 S3: the default file name holds `_YYYYMMDDHHMMSS_<TAG>`, so the night tree places it.
    An explicit name without one still writes, and the report says the tree cannot place it."""
    rec = _write(tmp_path, _build(nframes=1), "PPG.REC")
    assert r2p.main([rec, "--tz-offset-min", "0"]) == 0
    rep = json.loads(capsys.readouterr().out)
    assert rep["session_anchor"] is not None
    assert f"_{rep['session_anchor']}_ACC.txt" in os.path.basename(rep["out"])
    assert rep["session_anchor"] == rep["first_row"][:19].replace("-", "").replace(":", "").replace("T", "")
    assert not any("carries no" in w for w in rep["warnings"])
    assert r2p.main([rec, "-o", str(tmp_path / "plain.txt"), "--tz-offset-min", "0"]) == 0
    rep = json.loads(capsys.readouterr().out)
    assert rep["session_anchor"] is None
    assert any("plain.txt carries no _YYYYMMDDHHMMSS_<TAG> start stamp" in w for w in rep["warnings"])


def test_WXT13_the_report_says_the_host_column_was_never_measured_and_what_a_stamp_is(tmp_path, capsys):
    """Shrike 859 F1 + S2: the first column is the device clock, and a PPI beat carries its frame stamp."""
    assert r2p.main([_write(tmp_path, _build()), "-o", str(tmp_path / "o.txt"), "--tz-offset-min", "0"]) == 0
    rep = json.loads(capsys.readouterr().out)
    assert rep["host_column"] == r2p.HOST_COLUMN and "never measured" in rep["host_column"]
    assert rep["stamp_source"] == "sample device stamp"
    assert "shared by every beat" in r2p.stamp_source(pmd.MEAS_NAME[pmd.PPI])
    assert r2p.stamp_source(pmd.MEAS_NAME[pmd.ACC]) == "sample device stamp"


def test_WXT13_the_help_names_the_tool_and_every_option(capsys):
    with pytest.raises(SystemExit):
        r2p.main(["--help"])
    text = " ".join(capsys.readouterr().out.split())
    for part in (
        "Polar .REC (device flash) -> Polar Sensor Logger text",
        "write PSL text here (default: alongside, .txt)",
        "minutes to ADD to the device's UTC stamps",
        "correct only if the consumer expects UTC",
        "also write a decode report here",
    ):
        assert part in text, part


def test_WXT13_the_offset_reaches_the_rows_and_the_report_names_the_stream(tmp_path, capsys):
    rec = _write(tmp_path, _build(nframes=1))
    assert r2p.main([rec, "-o", str(tmp_path / "u.txt"), "--tz-offset-min", "0"]) == 0
    utc = json.loads(capsys.readouterr().out)
    assert r2p.main([rec, "-o", str(tmp_path / "l.txt"), "--tz-offset-min", "-240"]) == 0
    printed = capsys.readouterr().out
    assert printed.startswith('{\n  "file": '), "the report is indented by two spaces"
    loc = json.loads(printed)
    assert utc["meas"] == loc["meas"] == "acc"
    shift = _dt.datetime.fromisoformat(utc["first_row"]) - _dt.datetime.fromisoformat(loc["first_row"])
    assert shift == _dt.timedelta(hours=4)
    assert loc["delivered_fs"] is not None and 0 < loc["span_sec"] < 1


def test_WXT13_the_report_takes_the_stamp_source_from_the_decoded_stream(tmp_path, capsys, monkeypatch):
    ppi = {"file": "P.REC", "header": {}, "n_frames": 0, "rows": [], "warnings": [], "meas": pmd.MEAS_NAME[pmd.PPI]}
    monkeypatch.setattr(r2p, "convert", lambda path, tz: ppi)
    assert r2p.main([str(tmp_path / "P.REC"), "--tz-offset-min", "0"]) == 1
    assert "shared by every beat" in json.loads(capsys.readouterr().out)["stamp_source"]


# ── a pause in the file (board #19387, U25-2) ────────────────────────────────────────────────────
_S = 1_000_000_000


def _first_ns():
    return _ns(_dt.datetime.fromisoformat(STAMP) + _dt.timedelta(seconds=2))


def _stepped(steps_ns):
    """A container whose frame k is `steps_ns[k]` after frame k-1. Returns (bytes, the stamps)."""
    out, ns, stamps = bytearray(_header(STAMP, rate=52, res=16, ch=3)), _first_ns(), []
    for step in steps_ns:
        ns += step
        stamps.append(ns)
        out += _acc_frame(ns)
    return bytes(out), stamps


def _found(data):
    return [ns for _off, _meas, ns in r2p.find_frames(data, _dt.datetime.fromisoformat(STAMP))]


def test_a_pause_above_the_limit_does_not_end_the_conversion(tmp_path):
    data, stamps = _stepped([0, 2 * _S, 80 * _S, 2 * _S, 2 * _S])
    assert _found(data) == stamps
    res = r2p.convert(_write(tmp_path, data), tz_offset_min=0)
    assert res["n_frames"] == 5 and len(res["rows"]) == 25
    assert [w for w in res["warnings"] if "pause" in w] == [
        "pause of 80.0 s before frame 2 @0x0085 (a gap, not filled)"
    ]
    # the samples of the frame after the pause stay at its own stamp
    after = [t for t, _ns_, _v in res["rows"][10:15]]
    assert (after[-1] - after[0]).total_seconds() < 1.0


def test_a_step_under_the_limit_has_no_pause_warning(tmp_path):
    data, stamps = _stepped([0, 60 * _S - 1, 2 * _S])
    assert _found(data) == stamps
    res = r2p.convert(_write(tmp_path, data), tz_offset_min=0)
    assert not [w for w in res["warnings"] if "pause" in w]


def test_a_step_of_exactly_the_limit_is_a_pause_and_its_witness_admits_it(tmp_path):
    data, stamps = _stepped([0, 60 * _S, 60 * _S - 1])
    assert _found(data) == stamps
    res = r2p.convert(_write(tmp_path, data), tz_offset_min=0)
    assert len([w for w in res["warnings"] if "pause of 60.0 s before frame 1" in w]) == 1


def test_one_frame_after_a_pause_has_no_witness_and_is_not_accepted():
    data, stamps = _stepped([0, 2 * _S, 80 * _S])
    assert _found(data) == stamps[:2]


def test_a_witness_must_follow_the_held_frame_in_less_than_the_limit():
    """The frame at exactly the limit is no witness. It becomes the held frame, and its own witness
    admits it. The first held frame stays out."""
    data, stamps = _stepped([0, 80 * _S, 60 * _S, 2 * _S])
    assert _found(data) == [stamps[0], stamps[2], stamps[3]]


def test_a_second_frame_with_the_stamp_of_the_held_frame_is_no_witness():
    data, stamps = _stepped([0, 2 * _S, 80 * _S, 0])
    assert _found(data) == stamps[:2]


def test_a_stamp_before_the_last_accepted_stamp_is_not_a_frame():
    data, stamps = _stepped([0, 2 * _S, -1 * _S, 2 * _S])
    assert _found(data) == [stamps[0], stamps[1], stamps[3]]


# ── the edges of one frame scan (the mutation run of this change) ────────────────────────────────
_LO, _HI = 1_000, 10**15
_B = 100 * _S + 5_000


def _bare(ns):
    """One type byte, the stamp and two more bytes: the shortest shape the scan reads as a frame."""
    raw = bytes([pmd.ACC]) + struct.pack("<Q", ns) + b"\xab\xab"
    assert raw.count(bytes([pmd.ACC])) == 1, "the stamp must not hold the type byte"
    return raw


def _scan_raw(data):
    return r2p._frames_of(data, pmd.ACC, _LO, _HI)


def _scan(*stamps):
    return [ns for _off, _meas, ns in _scan_raw(b"".join(_bare(s) for s in stamps))]


def test_a_frame_at_the_first_byte_and_at_the_last_possible_byte_is_read():
    assert _scan_raw(_bare(_B)) == [(0, pmd.ACC, _B)]
    assert _scan_raw(_bare(_B) + _bare(_B + 1)) == [(0, pmd.ACC, _B), (11, pmd.ACC, _B + 1)]


def test_a_type_byte_with_less_than_ten_bytes_after_it_is_not_a_frame():
    assert _scan_raw(b"") == []
    assert _scan_raw(bytes([pmd.ACC])) == []
    assert _scan_raw(_bare(_B)[:10]) == []
    assert _scan_raw(_bare(_B) + bytes([pmd.ACC]) + b"\xab" * 3) == [(0, pmd.ACC, _B)]


def test_the_scan_window_excludes_both_of_its_ends():
    assert _scan(_LO) == []
    assert _scan(_LO + 1) == [_LO + 1]
    assert _scan(_HI) == []
    assert _scan(_HI - 1) == [_HI - 1]


def test_a_step_of_one_nanosecond_is_a_frame_and_a_step_of_zero_is_not():
    assert _scan(_B, _B + 1) == [_B, _B + 1]
    assert _scan(_B, _B) == [_B]


def test_a_frame_at_exactly_the_limit_is_not_accepted_without_a_witness():
    assert _scan(_B, _B + r2p.MAX_STEP_NS) == [_B]
    assert _scan(_B, _B + r2p.MAX_STEP_NS - 1) == [_B, _B + r2p.MAX_STEP_NS - 1]


def test_a_witness_one_nanosecond_after_the_held_frame_admits_it():
    assert _scan(_B, _B + 80 * _S, _B + 80 * _S + 1) == [_B, _B + 80 * _S, _B + 80 * _S + 1]


def test_a_frame_before_the_last_accepted_stamp_is_not_held():
    """A held frame is a frame AFTER a long step. A frame with an earlier stamp is not held, so the
    frame after it is no witness."""
    assert _scan(_B, _B + 10 * _S, _B + 5 * _S, _B + 6 * _S) == [_B, _B + 10 * _S]


def _window():
    lo = _ns(_dt.datetime.fromisoformat(STAMP)) - 60 * _S
    return lo, lo + 24 * 3600 * _S


def _one(ns):
    return _found(_header(STAMP, rate=52, res=16, ch=3) + _acc_frame(ns))


def test_the_window_starts_60_s_before_the_header_stamp_and_is_24_h_long():
    lo, hi = _window()
    assert _one(lo) == []
    assert _one(lo + 1) == [lo + 1]
    assert _one(hi) == []
    assert _one(hi - 1) == [hi - 1]


def test_two_streams_of_one_length_keep_the_first_type_in_sorted_order():
    first, second = sorted(pmd.MEAS_NAME)[:2]
    ns = _first_ns()
    head = _header(STAMP, rate=52, res=16, ch=3)
    data = head + bytes([second]) + struct.pack("<Q", ns) + b"\xab\xab"
    data += bytes([first]) + struct.pack("<Q", ns + _S) + b"\xab\xab"
    anchor = _dt.datetime.fromisoformat(STAMP)
    lo, hi = _window()
    assert [len(r2p._frames_of(data, m, lo, hi)) for m in (first, second)] == [1, 1]
    assert r2p.find_frames(data, anchor) == [(len(head) + 11, first, ns + _S)]


def test_the_pause_length_is_in_seconds_to_one_decimal(tmp_path):
    data, _stamps = _stepped([0, 60_250_000_001, 2 * _S])
    res = r2p.convert(_write(tmp_path, data), tz_offset_min=0)
    pauses = [w for w in res["warnings"] if "pause" in w]
    assert len(pauses) == 1 and pauses[0].startswith("pause of 60.3 s before frame 1 ")


@pytest.mark.parametrize("cut", [1, 3, 5])
def test_an_uncompressed_frame_that_ends_inside_a_sample_is_named_and_not_moved_in_time(tmp_path, cut):
    """The last record of a file cut short. Four whole samples stay, and the stamp of the frame belongs to the
    fifth, so no trim may give that stamp to the fourth."""
    whole, short = _acc_frame(_ns(_T0), pad=0), _acc_frame(_ns(_T0) + 100_000_000, pad=0)[:-cut]
    res = r2p.convert(_write(tmp_path, _header(rate=52, res=16, ch=3) + whole + short), tz_offset_min=0)
    assert len(res["rows"]) == 5 and res["rows"][-1][1] == _ns(_T0), "the whole frame only"
    assert len(res["warnings"]) == 1
    assert res["warnings"][0].startswith("frame 1 @0x") and "ends inside a sample" in res["warnings"][0]


def test_a_frame_stamp_of_zero_is_no_frame_even_when_the_header_reads_the_epoch_of_the_device():
    """A device with a reset clock states 2000-01-01, so the window of the search holds the stamp 0. The decoder
    gives no time for that stamp, and a row needs one."""
    data = _acc_frame(0) + _acc_frame(1_000_000_000)
    assert [ns for _o, _m, ns in r2p.find_frames(data, POLAR_EPOCH)] == [1_000_000_000]


def test_the_first_nanosecond_of_the_device_clock_is_a_time_and_zero_is_not():
    """A stamp of 0 is an absent time. The next value is a real one, at the lower edge of the window."""

    def one(ns):
        return bytes([2]) + struct.pack("<Q", ns) + b"\xff" * 4

    assert r2p.find_frames(one(0), r2p.POLAR_EPOCH) == []
    assert r2p.find_frames(one(1), r2p.POLAR_EPOCH) == [(0, 2, 1)]
