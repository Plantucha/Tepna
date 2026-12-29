# tepna-capture — tests/test_parse_dat.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""`parse_dat.py` — Wellue O2Ring S Format-A `.dat` decode.

The module shipped with no test file at all, which is the case `pyproject.toml` names as the thing
the coverage gate exists to prevent: an untested file reads as zero-coverage DEBT rather than as a
finding. It was 66 % (34 uncovered statements) and blocking #2132.

⚠️ **THE FIXTURE RULE, and it governs every byte below: a fixture must not be able to do something
the hardware cannot.** Two suites in this fleet went green this week while proving a property of
their own fake — a FakeDev answering `0xFF` where no ring we own does, and a FakeGattClient answering
a DIS characteristic this ring does not implement. So the invalid-sample tests here use the values
the device ACTUALLY emits — `0` for finger-off, and a sub-50 reading — and never an impossible
`spo2 = 150`, which would exercise the same `50 <= s <= 100` arm while proving nothing about a real
recording. Where a byte's reachability on hardware is genuinely unknown, the test says so rather
than implying it was verified.

Real `.dat` files are gitignored, so the regression story is SELF-CONSISTENCY (mean valid SpO2 ≈
trailer avg ±1; n_samples ≈ total_seconds) rather than a golden fixture — the module's own docstring
makes that the contract, and `test_self_consistency_*` pins both halves of it.
"""

import json
import datetime
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import parse_dat  # noqa: E402


HDR = b"\x00" * parse_dat.HEADER_LEN


def _samples(*triples):
    """Body bytes from (spo2, pulse, motion) triples — raw values, exactly as the device writes."""
    b = bytearray(HDR)
    for s, h, mo in triples:
        b += bytes([s, h, mo])
    return bytes(b)


TERMINATOR = bytes([0xFF, 0xFF, 0x00])


def _file(*triples, trailer=None):
    """A REALISTIC recording: header + samples + terminator + optional trailer.

    The terminator is the shape that a ring writes, so it is the default here. A file with a trailer
    and no terminator has a test of its own: the parser once read 16 samples out of its trailer.
    """
    return _samples(*triples) + TERMINATOR + (trailer or b"")


def _trailer(total_seconds=3, avg_spo2=97, score=78, avg_hr=64, min_spo2=95):
    t = bytearray(parse_dat._TRAILER_LEN)
    t[4:8] = parse_dat._SUBMAGIC
    t[12] = total_seconds & 0xFF
    t[13] = (total_seconds >> 8) & 0xFF
    t[34] = avg_spo2
    t[35] = min_spo2
    t[36] = 3
    t[37] = 1
    t[39] = 0
    t[40] = 0
    t[41] = 1
    t[42] = score
    t[47] = avg_hr
    return bytes(t)


# ── parse_oxy_dat ────────────────────────────────────────────────────────────────────────────────


def test_samples_decode_at_1hz_with_motion_scaled():
    """`sec` is the 1 Hz index and `motion` is the raw byte doubled (the OxyDex CSV scaling)."""
    meta, samples, trailer = parse_dat.parse_oxy_dat(_samples((97, 64, 3), (96, 65, 0)))
    assert meta == {
        "header_len": 10,
        "sample_hz": 1,
        "n_samples": 2,
        "finalized": False,
        "no_reading": 0,
        "readings_after_end": 0,
    }
    assert [s["sec"] for s in samples] == [0, 1]
    assert [s["spo2"] for s in samples] == [97, 96]
    assert [s["motion"] for s in samples] == [6, 0]
    assert trailer is None


NO_READING = (0xFF, 0xFF, 7)


def test_a_no_reading_record_inside_a_finished_file_keeps_its_second():
    """THE DEFECT: one such record at sample 50 of 100 ended the file there, and the rest went unread."""
    night = [(97, 60, 1)] * 50 + [NO_READING] + [(95, 61, 2)] * 49
    meta, samples, trailer = parse_dat.parse_oxy_dat(_samples(*night, *[NO_READING] * 10) + _trailer(110))
    assert trailer is not None and len(samples) == 100
    assert samples[50] == {"sec": 50, "spo2": None, "pulse": None, "motion": None}
    assert samples[51] == {"sec": 51, "spo2": 95, "pulse": 61, "motion": 4}
    assert (meta["no_reading"], meta["readings_after_end"]) == (1, 0)


def test_a_finger_off_stretch_before_the_end_run_is_not_a_reading():
    """The end is the first no-reading record behind the LAST reading; `0` is finger-off and counts for none."""
    data = _samples((97, 60, 1), NO_READING, (0, 0, 3), NO_READING) + _trailer(4)
    meta, samples, _trailer_read = parse_dat.parse_oxy_dat(data)
    assert len(samples) == 1 and meta["no_reading"] == 0 and meta["readings_after_end"] == 0


@pytest.mark.parametrize("last, n", [(49, 1), (50, 3), (100, 3), (101, 1)])
def test_the_last_reading_of_a_finished_file_is_an_spo2_from_50_to_100(last, n):
    data = _samples((97, 60, 1), NO_READING, (last, 60, 1), NO_READING) + _trailer(4)
    assert len(parse_dat.parse_oxy_dat(data)[1]) == n


def test_a_finished_file_with_no_reading_at_all_ends_at_its_first_marker():
    data = _samples((0, 0, 3), NO_READING, (0, 0, 3), NO_READING) + _trailer(4)
    meta, samples, _trailer_read = parse_dat.parse_oxy_dat(data)
    assert len(samples) == 1 and meta["readings_after_end"] == 0


@pytest.mark.parametrize("low, high, unread", [(50, 100, 2), (49, 101, 0)])
def test_with_no_trailer_the_first_marker_ends_the_data_and_the_later_readings_are_counted(low, high, unread):
    """The bytes behind the marker can be a scrambled trailer, so they are not samples. They are not silent."""
    data = _samples((97, 60, 1), (96, 60, 1), NO_READING, (low, 60, 1), (high, 60, 1))
    meta, samples, trailer = parse_dat.parse_oxy_dat(data)
    assert trailer is None and [s["spo2"] for s in samples] == [97, 96]
    assert (meta["no_reading"], meta["readings_after_end"]) == (0, unread)


def test_a_file_that_starts_with_the_marker_holds_no_sample():
    meta, samples, _t = parse_dat.parse_oxy_dat(_samples(NO_READING, (97, 60, 1)))
    assert samples == [] and meta["readings_after_end"] == 1


def test_only_both_bytes_make_a_no_reading_record():
    meta, samples, _t = parse_dat.parse_oxy_dat(_samples((0xFF, 60, 1), (97, 0xFF, 1), (97, 60, 1)))
    assert len(samples) == 3 and meta["no_reading"] == 0
    assert [s["motion"] for s in samples] == [2, 2, 2]


def test_the_csv_leaves_a_no_reading_second_blank_and_the_clock_goes_on(tmp_path):
    data = _samples((97, 60, 1), NO_READING, (95, 61, 2), NO_READING) + _trailer(4)
    _m, samples, _t = parse_dat.parse_oxy_dat(data)
    out = tmp_path / "x.csv"
    parse_dat.write_csv(str(out), samples, datetime.datetime(2026, 1, 2, 3, 4, 5))
    rows = [line.split(",") for line in out.read_text().splitlines()]
    assert [r[0] for r in rows[-3:]] == ["0", "1", "2"]
    assert rows[-2][2:] == ["", "", ""] and rows[-1][2:] == ["95", "61", "4"]


def test_the_csv_is_opened_so_that_no_host_adds_a_second_carriage_return(tmp_path, monkeypatch):
    """The csv module ends each row with CR LF itself. On Windows, where the USB tool also runs, any other
    `newline` gives CR CR LF. A Linux run cannot show that in the bytes, so this reads the call."""
    import builtins

    seen = []
    real = builtins.open

    def spy(*a, **k):
        seen.append(k.get("newline"))
        return real(*a, **k)

    monkeypatch.setattr(builtins, "open", spy)
    parse_dat.write_csv(str(tmp_path / "x.csv"), [], None)
    assert seen == [""]


def test_end_notes_are_empty_for_an_ordinary_file_and_name_each_count():
    assert parse_dat.end_notes({"no_reading": 0, "readings_after_end": 0}) == []
    assert parse_dat.end_notes({"no_reading": 3, "readings_after_end": 0}) == [
        "note: 3 s inside the recording have no reading (blank in the CSV)"
    ]
    assert parse_dat.end_notes({"no_reading": 0, "readings_after_end": 4}) == [
        "WARNING: 4 record(s) after the end marker look like SpO₂ readings, "
        "and the file has no trailer to say whether they are. They are NOT in the CSV."
    ]


def test_main_prints_the_end_notes(tmp_path, capsys, monkeypatch):
    p = tmp_path / "20260102030405.dat"
    p.write_bytes(_samples((97, 60, 1), NO_READING, (96, 60, 1)))
    monkeypatch.setattr(sys, "argv", ["parse_dat.py", str(p)])
    parse_dat.main()
    assert "WARNING: 1 record(s) after the end marker" in capsys.readouterr().out


def test_the_terminator_ends_the_stream_and_is_not_a_sample():
    """Both bytes must be 0xFF — that is the documented end-of-data marker."""
    data = _samples((97, 64, 1)) + bytes([0xFF, 0xFF, 0x00]) + bytes([98, 66, 1])
    meta, samples, _ = parse_dat.parse_oxy_dat(data)
    assert meta["n_samples"] == 1, "decoding continued past the terminator"


def test_finger_off_reads_as_None_not_as_a_low_reading():
    """`0` is what the ring writes with the finger off. It must not become a 0 % SpO2 datum.

    Deliberately NOT tested with `spo2 = 150`: that hits the same `50 <= s <= 100` arm while being a
    value no O2Ring emits, so it would prove a property of the fixture rather than of a recording.
    """
    _, samples, _ = parse_dat.parse_oxy_dat(_samples((0, 64, 0), (48, 64, 0)))
    assert [s["spo2"] for s in samples] == [None, None]
    assert [s["pulse"] for s in samples] == [64, 64], "a bad SpO2 must not invalidate its pulse"


def test_a_zero_pulse_reads_as_None():
    """`0` is the device's no-reading pulse; the sample survives with `pulse=None`."""
    _, samples, _ = parse_dat.parse_oxy_dat(_samples((97, 0, 0)))
    assert samples[0]["pulse"] is None and samples[0]["spo2"] == 97


def test_a_trailing_partial_record_is_dropped_not_padded():
    """A pull cut mid-record must not invent a sample from 1–2 bytes."""
    _, samples, _ = parse_dat.parse_oxy_dat(_samples((97, 64, 1)) + b"\x61\x40")
    assert len(samples) == 1


def test_the_trailer_is_read_only_behind_its_submagic():
    body = _samples((97, 64, 1), (96, 65, 1), (98, 63, 1))
    meta, samples, trailer = parse_dat.parse_oxy_dat(body + TERMINATOR + _trailer())
    assert meta["finalized"] is True and len(samples) == 3, "the terminator must stop the decode"
    assert trailer["total_seconds"] == 3 and trailer["avg_spo2"] == 97 and trailer["avg_hr"] == 64
    assert trailer["o2_score_x10"] == 78


def test_a_file_with_a_trailer_and_no_marker_gives_its_own_samples_only():
    """The 48 bytes of the trailer are not 16 samples. The count check permits 2 %, so in a recording of
    900 s the 16 false samples passed it."""
    body = _samples(*[(97, 64, 0)] * 900)
    meta, samples, trailer = parse_dat.parse_oxy_dat(body + _trailer(total_seconds=900))
    assert meta["n_samples"] == len(samples) == 900
    assert trailer["total_seconds"] == 900
    with_marker = parse_dat.parse_oxy_dat(body + TERMINATOR + _trailer(total_seconds=900))
    assert with_marker == (meta, samples, trailer), "the marker changes nothing about the result"


@pytest.mark.parametrize("torn", [b"", b"\x61", b"\x61\x40"])
@pytest.mark.parametrize("with_trailer", [True, False])
def test_a_torn_last_sample_is_no_sample_with_or_without_a_trailer(torn, with_trailer):
    """One or two bytes are not a sample. With a trailer behind them, a reader that goes one byte too far
    completes the sample out of the trailer."""
    data = _samples((97, 64, 0), (96, 65, 0)) + torn + (_trailer() if with_trailer else b"")
    _, samples, trailer = parse_dat.parse_oxy_dat(data)
    assert [s["spo2"] for s in samples] == [97, 96]
    assert (trailer is not None) is with_trailer


def test_a_file_of_exactly_one_trailer_is_read_as_one():
    _, samples, trailer = parse_dat.parse_oxy_dat(_trailer())
    assert samples == [] and trailer["avg_spo2"] == 97


def test_a_file_that_is_only_a_header_and_a_trailer_has_no_sample():
    meta, samples, trailer = parse_dat.parse_oxy_dat(_samples() + _trailer())
    assert (meta["n_samples"], samples) == (0, []) and trailer is not None


def test_a_scrambled_trailer_is_refused_rather_than_decoded():
    """An over-read USB pull scrambles the trailer; the wrong bytes must not be read as stats."""
    bad = bytearray(_trailer())
    bad[4:8] = b"\x00\x00\x00\x00"
    meta, _, trailer = parse_dat.parse_oxy_dat(_file((97, 64, 1), trailer=bytes(bad)))
    assert trailer is None and meta["finalized"] is False


def test_an_absent_o2_score_is_None_not_255():
    """`0xFF` in the score byte means "not computed" — surfacing 255 would be a fabricated score."""
    _, _, trailer = parse_dat.parse_oxy_dat(_file((97, 64, 1), trailer=_trailer(score=0xFF)))
    assert trailer["o2_score_x10"] is None


# ── oxy_start_dt ─────────────────────────────────────────────────────────────────────────────────


def test_the_start_instant_comes_from_the_filename_stamp():
    assert parse_dat.oxy_start_dt("/x/20260830132000.dat") == datetime.datetime(2026, 8, 30, 13, 20, 0)


@pytest.mark.parametrize("name", ["", None, "recording.dat", "/x/1234567890123.dat"])
def test_no_stamp_means_UNDATED_never_a_fabricated_time(name):
    """House rule #2: a missing stamp yields None. `datetime.now()` here would be a fabricated instant."""
    assert parse_dat.oxy_start_dt(name) is None


def test_a_14_digit_run_that_is_not_a_date_is_refused():
    """Digits are not calendar validity — `99999999999999` matches the regex and is not a time."""
    assert parse_dat.oxy_start_dt("99999999999999.dat") is None


def test_the_stamp_comes_from_the_one_owner_so_a_LONGER_run_refuses():
    """An unbounded run is not a stamp. `re.search(r"(\\d{14})")` stood here and was unbounded on
    both ends, so it answered with the first fourteen digits of a longer number. Measured
    2026-10-27: `202607252250581.dat` (fifteen digits) answered 2026-07-25 22:50:58, a stamp the
    name does not carry. `writers.file_start_stamp` anchors the run at both ends."""
    assert parse_dat.oxy_start_dt("202607252250581.dat") is None
    assert parse_dat.oxy_start_dt("2026072522505810.dat") is None


def test_a_date_shaped_id_AHEAD_of_the_stamp_does_not_win():
    """The audit F5 defect, on the one layout `parse_dat` reads. The old left-to-right search took
    the FIRST fourteen digits, so a capture-host name whose device field is itself date-shaped
    answered 2025-01-01 instead of the real start — eighteen months out, measured 2026-10-27. The
    owner reads the fields from the RIGHT."""
    name = "Wellue_O2Ring-S_20250101000000_20260725225058_STORED.dat"
    assert parse_dat.oxy_start_dt(name) == datetime.datetime(2026, 7, 25, 22, 50, 58)


def test_the_bare_device_name_still_resolves_after_the_delegation():
    """The one layout the device names itself, and the reason the owner grew a third branch rather
    than this module keeping a second copy of the rule. A delegation that lost this case would be a
    deletion, and no out-of-range probe above could see it."""
    assert parse_dat.oxy_start_dt("/x/20260830132000.dat") == datetime.datetime(2026, 8, 30, 13, 20, 0)
    assert parse_dat.oxy_start_dt("20260830132000.dat") == datetime.datetime(2026, 8, 30, 13, 20, 0)


@pytest.mark.parametrize(
    "name",
    [
        "20261332225058.dat",  # month 13
        "20260230120000.dat",  # Feb 30
        "20260725250000.dat",  # hour 25
    ],
)
def test_an_impossible_component_is_refused_not_rolled(name):
    """The TWO owners split the work here, and the split is the point.

    `writers.file_start_stamp` owns WHICH DIGITS are the stamp — it bounds the run to the
    `_`-split field beside the stream tag, so a longer run or a date-shaped id ahead of the
    stamp cannot win. It hands back the digits unvalidated. `strptime` then owns the
    COMPONENTS and raises on an impossible one. `Date.UTC`, which the JS siblings used to call
    directly, rolls instead of raising, which is the defect this unit removes.
    """
    assert parse_dat.oxy_start_dt(name) is None


@pytest.mark.parametrize(
    ("name", "want_year"),
    [
        ("19890725225058.dat", 1989),  # accepted: the century prefix is the owner's only year bound
        ("19000725225058.dat", 1900),
        ("18890725225058.dat", None),  # refused: outside `(?:19|20)`
    ],
)
def test_the_PYTHON_owners_year_bound_is_the_CENTURY_PREFIX_not_a_plausible_window(name, want_year):
    """MEASURED ASYMMETRY, 2026-10-27: the two stamp owners refuse different years.

    `DexClock.fileStamp` carries `CK_FSTAMP_MIN_YEAR = 1990` because it SCANS right-to-left over
    every digit run in a name and needs a plausibility test to tell a stamp from a serial.
    `writers.file_start_stamp` does not scan — the `_`-split layout tells it which field is the
    stamp — so its only year bound is `_DATE14`'s `(?:19|20)` prefix, and it accepts 1989.

    Asserting parity here would be asserting a floor this owner has never had: the first draft of
    this test did, and the gate read `assert datetime(1989, 7, 25, 22, 50, 58) is None`. Neither
    owner is wrong; a node that needs the tighter floor must say so at its own call site.
    """
    got = parse_dat.oxy_start_dt(name)
    if want_year is None:
        assert got is None
    else:
        assert got is not None and got.year == want_year


# ── self_consistency ─────────────────────────────────────────────────────────────────────────────


def test_consistency_is_undecidable_without_a_trailer():
    ok, notes = parse_dat.self_consistency([{"spo2": 97}], None)
    assert ok is None, "a missing trailer must be UNDECIDABLE, not a pass and not a failure"
    assert "no valid trailer" in notes[0]


def test_consistency_passes_when_the_body_matches_the_trailer():
    samples = [{"spo2": 97} for _ in range(100)]
    ok, notes = parse_dat.self_consistency(samples, {"avg_spo2": 97, "total_seconds": 100})
    assert ok is True and len(notes) == 2


def test_consistency_fails_when_the_mean_is_off_by_more_than_one():
    samples = [{"spo2": 92} for _ in range(100)]
    ok, _ = parse_dat.self_consistency(samples, {"avg_spo2": 97, "total_seconds": 100})
    assert ok is False


def test_all_samples_invalid_is_a_FAILURE_not_a_vacuous_pass():
    """No comparable SpO2 means the check proved nothing — it must not report ok."""
    ok, notes = parse_dat.self_consistency([{"spo2": None}], {"avg_spo2": 97, "total_seconds": 1})
    assert ok is False and "no valid spo2 samples" in notes[0]


def test_the_count_tolerance_scales_so_a_long_night_is_not_false_flagged():
    """A 6.2 h night legitimately drops a few 1 Hz samples; a fixed ±2 would red every real file."""
    samples = [{"spo2": 97} for _ in range(22462)]
    ok, _ = parse_dat.self_consistency(samples, {"avg_spo2": 97, "total_seconds": 22472})
    assert ok is True
    # …and the percentage is still a bound, not a blank cheque.
    ok2, _ = parse_dat.self_consistency(samples, {"avg_spo2": 97, "total_seconds": 30000})
    assert ok2 is False


@pytest.mark.parametrize("last, want", [(96, True), (95, False)])
def test_a_mean_exactly_one_away_agrees_and_more_does_not(last, want):
    samples = [{"spo2": 96}] * 99 + [{"spo2": last}]
    ok, _ = parse_dat.self_consistency(samples, {"avg_spo2": 97, "total_seconds": 100})
    assert ok is want


@pytest.mark.parametrize(
    "total, count, want", [(100, 98, True), (100, 97, False), (1000, 980, True), (1000, 979, False)]
)
def test_a_count_exactly_at_the_tolerance_agrees_and_one_more_does_not(total, count, want):
    ok, _ = parse_dat.self_consistency([{"spo2": 97}] * count, {"avg_spo2": 97, "total_seconds": total})
    assert ok is want


def test_the_lowest_reading_of_the_trailer_is_read_and_a_sentinel_is_none():
    for raw, want in ((88, 88), (0, None), (255, None)):
        _, _, tr = parse_dat.parse_oxy_dat(_file((97, 60, 0), trailer=_trailer(min_spo2=raw)))
        assert tr["min_spo2"] == want


# ── write_csv ────────────────────────────────────────────────────────────────────────────────────


def test_csv_writes_absolute_times_when_the_start_is_known(tmp_path):
    out = tmp_path / "o.csv"
    samples = [{"sec": 0, "spo2": 97, "pulse": 64, "motion": 6}, {"sec": 1, "spo2": None, "pulse": None, "motion": 0}]
    parse_dat.write_csv(str(out), samples, datetime.datetime(2026, 8, 30, 13, 20, 0))
    rows = out.read_text().strip().split("\n")
    assert rows[0] == "sec,time,spo2,pulse,motion"
    assert rows[1].startswith("0,2026-08-30T13:20:00,97,64,6")
    assert rows[2] == "1,2026-08-30T13:20:01,,,0", "None must write EMPTY, never the string 'None'"


def test_csv_leaves_time_blank_when_the_recording_is_undated(tmp_path):
    out = tmp_path / "o.csv"
    parse_dat.write_csv(str(out), [{"sec": 0, "spo2": 97, "pulse": 64, "motion": 0}], None)
    assert out.read_text().strip().split("\n")[1] == "0,,97,64,0"


# ── the synthetic builder, and the round trip the module documents ───────────────────────────────


def test_the_synthetic_dat_round_trips_through_the_real_parser():
    """This is the module's own regression: build → parse → self-consistency, no golden file."""
    data, n, avg = parse_dat._build_synthetic_dat()
    meta, samples, trailer = parse_dat.parse_oxy_dat(data)
    assert meta["n_samples"] == n and trailer["total_seconds"] == n and trailer["avg_spo2"] == avg
    ok, _ = parse_dat.self_consistency(samples, trailer)
    assert ok is True


def test_the_synthetic_fixture_cannot_emit_a_reading_the_ring_cannot():
    """The fixture rule, asserted rather than trusted.

    Every SpO2 byte must be one the hardware produces: 0 (finger off) or 50–100. A builder that
    drifted into 101–254 would still round-trip and would still pass every test above, while pinning
    a recording no O2Ring can write.
    """
    data, _, _ = parse_dat._build_synthetic_dat()
    body = data[parse_dat.HEADER_LEN : -parse_dat._TRAILER_LEN]
    for i in range(0, len(body) - 2, 3):
        s, h = body[i], body[i + 1]
        if s == 0xFF and h == 0xFF:
            break
        assert s == 0 or 50 <= s <= 100, f"synthetic SpO2 {s} is not a value this ring emits"
        assert 0 <= h < 0xFF, f"synthetic pulse {h} is not a value this ring emits"


# ── main() ───────────────────────────────────────────────────────────────────────────────────────


def test_main_decodes_a_file_and_reports_the_trailer(tmp_path, capsys, monkeypatch):
    dat = tmp_path / "20260830132000.dat"
    body = _samples(*[(97, 64, 1) for _ in range(3)])
    dat.write_bytes(body + TERMINATOR + _trailer())
    monkeypatch.setattr(sys, "argv", ["parse_dat.py", str(dat)])
    parse_dat.main()
    out = capsys.readouterr().out
    assert "decoded 3 samples" in out and "trailer stats:" in out
    assert "self-consistency: PASS" in out
    assert (tmp_path / "20260830132000.csv").exists(), "the default output path is <dat>.csv"


def test_main_says_UNDATED_rather_than_inventing_a_start(tmp_path, capsys, monkeypatch):
    dat = tmp_path / "nostamp.dat"
    dat.write_bytes(_file((97, 64, 1)))
    monkeypatch.setattr(sys, "argv", ["parse_dat.py", str(dat), "-o", str(tmp_path / "x.csv")])
    parse_dat.main()
    out = capsys.readouterr().out
    assert "UNDATED" in out and "No start time is fabricated" in out


def test_main_reports_a_missing_trailer_rather_than_staying_silent(tmp_path, capsys, monkeypatch):
    dat = tmp_path / "20260830132000.dat"
    dat.write_bytes(_file((97, 64, 1)))
    monkeypatch.setattr(sys, "argv", ["parse_dat.py", str(dat)])
    parse_dat.main()
    assert "no valid 48-byte trailer" in capsys.readouterr().out


def test_main_flags_a_failed_consistency_with_the_offset_hint(tmp_path, capsys, monkeypatch):
    """The CHECK branch must name the likely cause — a shifted FILE_DATA header offset."""
    dat = tmp_path / "20260830132000.dat"
    dat.write_bytes(_file((80, 64, 1), trailer=_trailer(total_seconds=999, avg_spo2=97)))
    monkeypatch.setattr(sys, "argv", ["parse_dat.py", str(dat)])
    parse_dat.main()
    out = capsys.readouterr().out
    assert "self-consistency: CHECK" in out and "header offset" in out


def test_main_requires_a_file_or_selftest(monkeypatch):
    monkeypatch.setattr(sys, "argv", ["parse_dat.py"])
    with pytest.raises(SystemExit) as e:
        parse_dat.main()
    assert e.value.code == 2, "argparse error exit"


def test_main_selftest_exits_zero(monkeypatch):
    monkeypatch.setattr(sys, "argv", ["parse_dat.py", "--selftest"])
    with pytest.raises(SystemExit) as e:
        parse_dat.main()
    assert e.value.code == 0


# ── storage_interval: the cadence the file does not record ───────────────────────────────────────


def test_a_1hz_file_implies_an_interval_of_one():
    """The ordinary case: 120 samples, 120 s. Nothing to warn about."""
    trailer = {"total_seconds": 120}
    samples = [{"spo2": 97} for _ in range(120)]
    assert parse_dat.implied_interval_s(samples, trailer) == 1.0
    assert parse_dat.looks_like_interval(1.0) is False, "1 s is the ordinary case, not 'an interval'"


def test_a_2s_ring_is_detected_from_the_trailer_alone():
    """The bug this guards: a ring set to storage_interval=2 writes half as many samples for the same
    wall time, and nothing in the 10-byte header says so."""
    trailer = {"total_seconds": 240}
    samples = [{"spo2": 97} for _ in range(120)]
    assert parse_dat.implied_interval_s(samples, trailer) == 2.0
    assert parse_dat.looks_like_interval(2.0) is True


@pytest.mark.parametrize(
    "ratio,expected",
    [
        (None, False),  # no trailer
        (0.5, False),  # more samples than seconds — not a cadence
        (1.0, False),  # ordinary
        (1.4, False),  # below the floor
        (2.0, True),
        (4.0, True),
        (60.0, True),  # the documented ceiling, inclusive
        (61.0, False),  # just past it
        (999.0, False),  # a broken file, not a slow recorder
        (2.06, True),  # 3% high: a recording that dropped a few samples still reads as 2s
        (2.4, False),  # not near an integer
    ],
)
def test_the_cadence_bound_admits_real_intervals_and_refuses_faults(ratio, expected):
    assert parse_dat.looks_like_interval(ratio) is expected


def test_implied_interval_is_None_when_nothing_can_be_told():
    assert parse_dat.implied_interval_s([], {"total_seconds": 10}) is None
    assert parse_dat.implied_interval_s([{"spo2": 97}], None) is None
    assert parse_dat.implied_interval_s([{"spo2": 97}], {}) is None
    assert parse_dat.implied_interval_s([{"spo2": 97}], {"total_seconds": 0}) is None


def test_consistency_names_the_interval_instead_of_blaming_the_header():
    """A 1/4 sample count is a 4 s ring. Calling it a header offset sends a reader to the wrong file."""
    samples = [{"spo2": 97} for _ in range(100)]
    ok, notes = parse_dat.self_consistency(samples, {"avg_spo2": 97, "total_seconds": 400})
    assert ok is False
    assert any("storage_interval=4s" in n for n in notes)
    assert any("NOT a shifted header offset" in n for n in notes)


def test_an_ordinary_count_failure_still_gets_no_interval_note():
    """A count that is not a clean multiple must not be explained away as a cadence."""
    samples = [{"spo2": 97} for _ in range(100)]
    _, notes = parse_dat.self_consistency(samples, {"avg_spo2": 97, "total_seconds": 137})
    assert not any("storage_interval" in n for n in notes)


def test_csv_times_are_scaled_by_the_interval(tmp_path):
    """The actual harm: absolute timestamps. At 2 s/sample the third row is +4 s, not +2 s."""
    out = tmp_path / "o.csv"
    samples = [{"sec": i, "spo2": 97, "pulse": 64, "motion": 0} for i in range(3)]
    parse_dat.write_csv(str(out), samples, datetime.datetime(2026, 8, 30, 13, 20, 0), 2.0)
    rows = out.read_text().strip().split("\n")
    assert rows[1].startswith("0,2026-08-30T13:20:00,")
    assert rows[2].startswith("2,2026-08-30T13:20:02,")
    assert rows[3].startswith("4,2026-08-30T13:20:04,")


def test_csv_keeps_a_part_of_a_second(tmp_path):
    out = tmp_path / "o.csv"
    samples = [{"sec": i, "spo2": 97, "pulse": 64, "motion": 0} for i in range(3)]
    parse_dat.write_csv(str(out), samples, None, 1.5)
    assert [line.split(",")[0] for line in out.read_text().splitlines()[1:]] == ["0", "1.5", "3"]


def test_csv_default_is_unchanged_at_one_second(tmp_path):
    """Every existing caller keeps its exact behaviour — the default must be byte-identical."""
    a, b = tmp_path / "a.csv", tmp_path / "b.csv"
    samples = [{"sec": i, "spo2": 97, "pulse": 64, "motion": 0} for i in range(3)]
    parse_dat.write_csv(str(a), samples, datetime.datetime(2026, 8, 30, 13, 20, 0))
    parse_dat.write_csv(str(b), samples, datetime.datetime(2026, 8, 30, 13, 20, 0), 1.0)
    assert a.read_text() == b.read_text()
    assert "0,2026-08-30T13:20:00,97,64,0" in a.read_text()


def test_main_warns_and_scales_when_the_ring_was_not_at_1hz(tmp_path, capsys, monkeypatch):
    """End to end: 3 samples against a 6 s trailer is a 2 s ring."""
    dat = tmp_path / "20260830132000.dat"
    dat.write_bytes(_file((97, 64, 1), (96, 65, 1), (98, 63, 1), trailer=_trailer(total_seconds=6)))
    monkeypatch.setattr(sys, "argv", ["parse_dat.py", str(dat)])
    parse_dat.main()
    out = capsys.readouterr().out
    assert "WARNING" in out and "storage_interval=2s" in out
    assert "2 s/sample, from the trailer" in out
    rows = (tmp_path / "20260830132000.csv").read_text().strip().split("\n")
    assert rows[2].startswith("2,2026-08-30T13:20:02,")


def test_main_says_1hz_is_an_ASSUMPTION_not_a_fact(tmp_path, capsys, monkeypatch):
    """House rule: the file carries no cadence, so the output must not print '1 Hz' as though it did."""
    dat = tmp_path / "20260830132000.dat"
    dat.write_bytes(_file((97, 64, 1), (96, 65, 1), (98, 63, 1), trailer=_trailer(total_seconds=3)))
    monkeypatch.setattr(sys, "argv", ["parse_dat.py", str(dat)])
    parse_dat.main()
    out = capsys.readouterr().out
    assert "assumed" in out and "the file carries no cadence" in out
    assert "WARNING" not in out


# ─────────────────────────────────────────────────────────────────────────────────────────────────
# The diff-scoped mutation gate reported 21 survivors on this branch's changed lines (#2184, merged
# with that check red). Triaged, they are three different things and only one is a test gap:
#
#   ~19 · COSMETIC — `help="..."` -> `help=None`, `print(f"...")` -> `print(None)`, `ap.error(None)`.
#          argparse help text and CLI formatting. Nothing should assert these.
#     1 · EQUIVALENT — `ratio < 1.5` -> `ratio <= 1.5`. The two differ only at exactly 1.5, and there
#          BOTH return False: the original falls through to the tolerance test where
#          abs(1.5 - round(1.5)) == 0.5 > 0.05 * 2 == 0.1. Unkillable by construction, not a gap.
#     1 · REAL — the one below.
def test_the_cadence_tolerance_boundary_is_INCLUSIVE():
    """`abs(ratio - round(ratio)) <= 0.05 * round(ratio)` — the `<=` was unpinned, so flipping it to
    `<` survived. It is reachable: exact float equality needs 0.05*n <= 0.5, i.e. n <= 10, and at
    n = 10 both sides are exactly 0.5. A ratio of 10.5 is exactly 5 % from a round 10, which the
    stated 5 % tolerance admits — so the boundary belongs to the accepting side, and saying so is
    what stops a later `<` from silently narrowing the rule."""
    assert parse_dat.looks_like_interval(10.5) is True
    assert parse_dat.looks_like_interval(9.5) is True
    # ...and just outside it is refused, so this pins a boundary rather than a direction.
    assert parse_dat.looks_like_interval(2.1) is False


def test_the_csv_interval_has_one_owner_and_is_1_when_nothing_says_otherwise():
    samples = [{"spo2": 97}] * 100
    assert parse_dat.csv_interval_s(samples, {"total_seconds": 200}) == 2.0
    assert parse_dat.csv_interval_s(samples, {"total_seconds": 203}) == 2.0, "whole seconds, never the ratio"
    assert isinstance(parse_dat.csv_interval_s(samples, {"total_seconds": 200}), float)
    for trailer in (None, {"total_seconds": 100}, {"total_seconds": 137}, {"total_seconds": 0}):
        assert parse_dat.csv_interval_s(samples, trailer) == 1.0, trailer
    assert parse_dat.csv_interval_s([], {"total_seconds": 200}) == 1.0


# ── a trailer byte that is no measurement ────────────────────────────────────────────────────────────
@pytest.mark.parametrize("raw", [0, 255])
def test_a_trailer_vital_of_0_or_255_is_None_and_the_mean_is_not_compared(raw):
    data = _file((97, 60, 0), (97, 60, 0), (97, 60, 0), trailer=_trailer(avg_spo2=raw, min_spo2=raw, avg_hr=raw))
    _meta, samples, trailer = parse_dat.parse_oxy_dat(data)
    assert (trailer["avg_spo2"], trailer["min_spo2"], trailer["avg_hr"]) == (None, None, None)
    ok, notes = parse_dat.self_consistency(samples, trailer)
    assert ok is None and "states no average SpO₂" in notes[0] and "n_samples 3" in notes[1]


def test_a_wrong_count_is_a_finding_when_the_trailer_states_no_average_too():
    ok, _notes = parse_dat.self_consistency([{"spo2": 97}] * 10, {"avg_spo2": None, "total_seconds": 500})
    assert ok is False


def test_the_command_says_NOT_COMPARED_and_does_not_blame_the_header(tmp_path, monkeypatch, capsys):
    p = tmp_path / "20260830132000.dat"
    p.write_bytes(_file((97, 60, 0), (97, 60, 0), (97, 60, 0), trailer=_trailer(avg_spo2=0)))
    monkeypatch.setattr(sys, "argv", ["parse_dat.py", str(p)])
    parse_dat.main()
    out = capsys.readouterr().out
    assert "self-consistency: NOT COMPARED" in out and "header offset" not in out


# ── each byte of the file at the edge of its range ───────────────────────────────────────────────────
def test_a_sample_byte_at_the_edge_of_its_range():
    triples = [(49, 0, 1), (50, 1, 2), (100, 254, 3), (101, 255, 4), (255, 60, 5), (97, 60, 6)]
    _meta, samples, trailer = parse_dat.parse_oxy_dat(_file(*triples))
    assert trailer is None
    assert [(s["sec"], s["spo2"], s["pulse"], s["motion"]) for s in samples] == [
        (0, None, None, 2),
        (1, 50, 1, 4),
        (2, 100, 254, 6),
        (3, None, None, 8),
        (4, None, 60, 10),
        (5, 97, 60, 12),
    ]


def test_each_trailer_field_reads_its_own_bytes_in_a_file_that_is_only_a_trailer():
    t = bytearray(range(100, 148))
    t[4:8] = parse_dat._SUBMAGIC
    t[13], t[14], t[40], t[41] = 3, 77, 2, 9
    _meta, _samples, trailer = parse_dat.parse_oxy_dat(bytes(t))
    assert trailer == {
        "finalized": True,
        "total_seconds": 112 + 3 * 256,
        "avg_spo2": 134,
        "min_spo2": 135,
        "desat_ge3": 136,
        "desat_ge4": 137,
        "seconds_below_90": 139 + 2 * 256,
        "episodes_below_90": 9,
        "o2_score_x10": 142,
        "avg_hr": 147,
    }


def test_a_file_without_a_trailer_says_only_that():
    assert parse_dat.self_consistency([], None) == (
        None,
        ["no valid trailer (unfinalized file, or wrong trailer offset)"],
    )


def test_a_count_at_the_limit_is_not_reported_as_a_slow_ring():
    """Two samples and four seconds: the difference is the limit itself, and the ratio is a clean 2."""
    samples = [{"spo2": 97}] * 2
    ok, notes = parse_dat.self_consistency(samples, {"avg_spo2": 97, "total_seconds": 4})
    assert ok is True and len(notes) == 2


# ── the whole text of the command ────────────────────────────────────────────────────────────────────
def _command(monkeypatch, *argv):
    monkeypatch.setattr(sys, "argv", ["parse_dat.py", *map(str, argv)])
    parse_dat.main()


def test_the_command_prints_each_trailer_field_and_each_note(tmp_path, monkeypatch, capsys):
    p = tmp_path / "20260830132000.dat"
    p.write_bytes(_file((97, 60, 0), (97, 60, 0), (97, 60, 0), trailer=_trailer()))
    _command(monkeypatch, p)
    _meta, samples, trailer = parse_dat.parse_oxy_dat(p.read_bytes())
    _ok, notes = parse_dat.self_consistency(samples, trailer)
    *prose, last = capsys.readouterr().out.splitlines()
    assert prose == [
        f"decoded 3 samples (1 s/sample assumed — the file carries no cadence) -> {tmp_path / '20260830132000.csv'}",
        "trailer stats:",
        *[f"  {k}: {v}" for k, v in trailer.items()],
        "self-consistency: PASS",
        *[f"  - {n}" for n in notes],
    ]
    want, got = parse_dat.consistency_verdict(samples, trailer, str(p)), json.loads(last)
    for obj in (want, got):
        obj.pop("at", None)
    assert got == want


def test_the_command_says_when_a_file_has_no_trailer(tmp_path, monkeypatch, capsys):
    p = tmp_path / "20260830132000.dat"
    p.write_bytes(_file((97, 60, 0)))
    _command(monkeypatch, p)
    assert capsys.readouterr().out.splitlines()[1] == (
        "no valid 48-byte trailer (file may be unfinalized, or an over-read USB pull scrambled it). "
        "Sample decode still written."
    )


def test_the_sample_object_is_printed_with_an_indent_of_one(monkeypatch, capsys):
    with pytest.raises(SystemExit) as end:
        _command(monkeypatch, "--verdict-sample")
    out = capsys.readouterr().out
    assert end.value.code == 0 and out == json.dumps(json.loads(out), indent=1) + "\n"
    assert json.loads(out)["schema"] == "tepna.verdict/1"


def test_the_command_names_what_it_needs_and_explains_each_option(monkeypatch, capsys):
    monkeypatch.setenv("COLUMNS", "200")
    with pytest.raises(SystemExit) as end:
        _command(monkeypatch)
    assert end.value.code == 2 and "error: provide a .dat file or --selftest" in capsys.readouterr().err
    with pytest.raises(SystemExit):
        _command(monkeypatch, "--help")
    text = " ".join(capsys.readouterr().out.split())
    for line in (
        "path to a .dat recording",
        "output CSV path (default: <dat>.csv)",
        "print one tepna.verdict/1 object over the synthetic .dat and exit (the adoption gate reads this)",
    ):
        assert line in text
