# tepna-capture — tests/test_row_holes.py
# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""A hole inside a file is not `captured` on the timeline strip (Tern TL-1 step 2, #27555). Made-up input only."""

import datetime as dt
import io
import os
import random

import pytest

import nights_index
import row_holes
import timeline

T0 = dt.datetime(2026, 11, 6, 22)
HEAD = "Phone timestamp;x\n"
DEV = {"name": "H10", "vendor": "Polar", "model": "H10", "device_id": "TEST0001", "address": "AA:BB:CC:DD:EE:01"}


@pytest.fixture(autouse=True, params=["_each_row", "_between"])
def reader(request, monkeypatch):
    """Each test runs with both readers: the pass of a small file and the bisection of a large one."""
    if request.param == "_between":
        monkeypatch.setattr(row_holes, "_PASS_MAX", 0)
    row_holes._memo.clear()
    yield request.param
    row_holes._memo.clear()


def _rows(seconds, t0=T0):
    return "".join(f"{(t0 + dt.timedelta(seconds=s)).isoformat(timespec='milliseconds')};1\n" for s in seconds)


def _file(tmp_path, seconds, name="a.txt", head=HEAD):
    p = tmp_path / name
    p.write_text(head + _rows(seconds))
    return str(p)


def _span(*parts, step=1.0):
    return [a + i * step for a, b in parts for i in range(int((b - a) / step))]


# ── the reader ────────────────────────────────────────────────────────────────────────────────
def test_a_file_with_no_hole_gives_an_empty_list_and_not_none(tmp_path):
    assert row_holes.file_holes(_file(tmp_path, _span((0, 600)))) == ([], None)


def test_each_hole_is_the_pair_of_rows_around_it_from_the_first_row(tmp_path):
    p = _file(tmp_path, _span((0, 600), (1200, 1500), (1510, 1800)))
    assert row_holes.file_holes(p) == ([(599.0, 1200.0), (1499.0, 1510.0)], None)


def test_a_step_equal_to_the_cut_is_no_hole(tmp_path):
    """At one row a second the cut is 5 s, five times the cadence."""
    assert row_holes.file_holes(_file(tmp_path, [*range(100), *range(104, 200)])) == ([], None)
    p = tmp_path / "c.txt"
    p.write_text(HEAD + _rows(range(100)) + "no stamp here\n" * 2000 + _rows(range(104, 200)))
    assert row_holes.file_holes(str(p)) == ([], None), "the pair is far apart in the file"
    p = _file(tmp_path, [*range(100), 104.001, *range(105, 200)], "b.txt")
    got, why = row_holes.file_holes(p)
    assert why is None and got == [pytest.approx((99.0, 104.001), abs=1e-5)]


def test_the_bisection_finds_what_a_pass_over_each_row_finds(tmp_path):
    rng = random.Random(7)
    for n in range(40):
        step = rng.choice([0.05, 0.2, 1.0])
        t, secs = 0.0, []
        for _ in range(rng.randrange(30, 4000)):
            secs.append(round(t, 3))
            t += step if rng.random() > 0.01 else rng.uniform(0.1, 60)
        p = _file(tmp_path, secs, f"r{n}.txt")
        cut = nights_index._cadence_gap(p)
        want = [(a, b) for a, b in zip(secs, secs[1:]) if b - a > cut]
        got, why = row_holes.file_holes(p)
        assert why is None and got == [pytest.approx(pair, abs=1e-5) for pair in want], (n, len(want))


def _full_pass(secs, cut):
    pairs = list(zip(secs, secs[1:]))
    return None if any(b < a - 60 for a, b in pairs) else [(a, b) for a, b in pairs if b - a > cut]


def test_a_file_that_grows_gives_what_a_full_pass_gives(tmp_path):
    """Rows of many lengths, many holes, and a second read after each growth (H-2)."""
    rng = random.Random(27693)
    holes = 0
    for n in range(300):
        t, secs, lines = 0.0, [], []
        for _ in range(rng.randrange(2, 120)):
            secs.append(round(t, 3))
            stamp = (T0 + dt.timedelta(seconds=secs[-1])).isoformat(timespec="milliseconds")
            lines.append(stamp + ";" + "1" * rng.randrange(1, 60) + "\n")
            t += 1.0 if rng.random() > 0.2 else rng.uniform(3, 60)
        p = tmp_path / f"g{n}.txt"
        for upto in (rng.randrange(1, len(secs) + 1), len(secs)):
            p.write_text(HEAD + "".join(lines[:upto]))
            want = _full_pass(secs[:upto], nights_index._cadence_gap(str(p)))
            got, why = row_holes.file_holes(str(p))
            assert why is None and got == [pytest.approx(pair, abs=1e-5) for pair in want], (n, upto)
        holes += len(want)
    assert holes > 1000


@pytest.mark.parametrize("pad", range(4))
def test_a_row_that_starts_at_the_middle_byte_is_seen(tmp_path, pad):
    """Three rows with a hole after each. The middle row is one byte longer than the first when `pad` is 1, so
    it starts at the byte that halves the block."""
    a, b, c = _rows([0, 100, 200]).splitlines(keepends=True)
    p = tmp_path / "a.txt"
    p.write_text(HEAD + a + b[:-1] + "1" * pad + "\n" + c)
    assert row_holes.file_holes(str(p)) == ([(0.0, 100.0), (100.0, 200.0)], None)


@pytest.mark.parametrize("back", [61, 70, 90, 300])
def test_a_small_step_back_in_a_slow_stream_refuses(tmp_path, monkeypatch, back):
    """At 1 Hz the normal time of the rows around the step hides it from a block of 16 KB (Tern H-1)."""
    monkeypatch.undo()
    for at in range(3000, 3600, 50):
        p = _file(tmp_path, [*range(at), *range(at - 1 - back, 7000)], f"{at}.txt")
        assert row_holes.file_holes(p) == (None, "clock-seam"), at


def test_a_hole_is_a_pair_of_neighbour_rows_also_inside_an_overlap(tmp_path, monkeypatch):
    """The pass compares each row with the row before it, as the Nights page does, and not with the latest."""
    monkeypatch.undo()
    p = _file(tmp_path, [*range(100), *range(70, 76), *range(95, 200)])
    assert row_holes.file_holes(p) == ([(75.0, 95.0)], None)


def test_the_size_of_a_file_chooses_its_reader(tmp_path, monkeypatch):
    p = _file(tmp_path, range(100))
    size = os.path.getsize(p)
    used = []
    for name in ("_each_row", "_between"):
        monkeypatch.setattr(row_holes, name, lambda *a, name=name: used.append(name) or [])
    for most in (size, size - 1):
        row_holes._memo.clear()
        monkeypatch.setattr(row_holes, "_PASS_MAX", most)
        row_holes.file_holes(p)
    assert used == ["_each_row", "_between"]


def test_lines_with_no_stamp_and_a_row_with_no_end_are_not_rows(tmp_path):
    p = tmp_path / "a.txt"
    note = "# a note\n" * 40
    p.write_text(note + HEAD + _rows(_span((0, 60))) + note + _rows(_span((100, 160))) + note + "2026-11-06T23:0")
    assert row_holes.file_holes(str(p)) == ([(59.0, 100.0)], None)


def test_a_long_text_with_no_stamp_between_two_neighbours_is_no_hole(tmp_path):
    p = tmp_path / "a.txt"
    p.write_text(HEAD + _rows(range(60)) + "no stamp here\n" * 2000 + _rows(range(60, 120)))
    assert row_holes.file_holes(str(p)) == ([], None)


def test_a_file_that_got_shorter_during_the_read_ends_the_search():
    fh = io.BytesIO(b"x\ny\n")
    assert row_holes._row_from(fh, 1, 1000) is None


A, B, C = (r.encode() for r in _rows([0, 1, 100]).splitlines(keepends=True))
S0 = T0.replace(tzinfo=dt.timezone.utc).timestamp()


def test_a_row_counts_from_its_own_first_byte_and_only_before_the_limit():
    fh = io.BytesIO(b"x\nno\nno\n" + A)
    assert row_holes._row_from(fh, 1, 9) == (8, S0)
    assert row_holes._row_from(fh, 8, 9) == (8, S0), "a row that starts at the asked byte is seen"
    assert row_holes._row_from(fh, 1, 8) is None, "a row that starts at the limit belongs to the other half"
    two = io.BytesIO(A + B)
    assert row_holes._row_from(two, len(A) + 1, 1000) is None, "a row that starts one byte earlier is not"


def test_a_stamp_keeps_its_microseconds_and_reads_beside_a_byte_that_is_no_text():
    assert row_holes._stamp(b"2026-11-06T22:00:00.999999;\xff\n") == S0 + 0.999999


def test_the_first_row_is_looked_for_from_byte_zero_and_no_further_than_the_edge(monkeypatch):
    fh = io.BytesIO(A + B)
    fh.read()
    assert row_holes._first_row(fh) == (0, S0)
    assert row_holes._first_row(io.BytesIO(b"no\nno\n" + A)) == (6, S0)
    monkeypatch.setattr(row_holes, "_EDGE", 6)
    assert row_holes._first_row(io.BytesIO(b"no\nno\n" + A)) is None


def test_the_last_row_is_the_last_one_inside_the_stated_size(monkeypatch):
    assert row_holes._last_row(io.BytesIO(A), len(A)) == (0, S0), "a file of one row, from byte zero"
    two = len(A) + len(B)
    assert row_holes._last_row(io.BytesIO(A + B + C), two) == (len(A), S0 + 1)
    monkeypatch.setattr(row_holes, "_EDGE", len(B) + 5)
    assert row_holes._last_row(io.BytesIO(A + B + C), two) == (len(A), S0 + 1), "the tail starts inside row A"


def test_the_pass_stops_at_the_last_row_that_it_was_given():
    """A row that lands during the read belongs to the next read."""
    assert row_holes._each_row(io.BytesIO(A + B + C), (0, S0), (len(A), S0 + 1), 5) == []


def test_a_block_within_the_cut_and_the_size_is_not_opened():
    """Equal to the two limits is within them. With no file, a further read is an error."""
    out: list = []
    a, b = (5, S0), (5 + row_holes._BLOCK, S0 + 5)
    assert row_holes._split(None, a, b, b[0], 5.0, out) is True and out == []  # type: ignore[arg-type]


def test_the_csv_layout_of_the_ring_reads_too(tmp_path):
    p = tmp_path / "ring.csv"
    secs = _span((0, 60), (300, 360))
    p.write_text(
        "Time,Oxygen Level\n" + "".join(f"{T0 + dt.timedelta(seconds=s):%H:%M:%S %d/%m/%Y},97\n" for s in secs)
    )
    assert row_holes.file_holes(str(p)) == ([(59.0, 300.0)], None)


def test_a_hole_over_midnight_is_one_hole(tmp_path):
    assert row_holes.file_holes(_file(tmp_path, _span((7000, 7100), (7500, 7600)))) == ([(99.0, 500.0)], None)


@pytest.mark.parametrize(
    ("text", "why"),
    [("", "no-row-stamps"), (HEAD, "no-row-stamps"), (HEAD + "2026-11-06T22:00:00.000", "no-row-stamps")],
)
def test_a_file_with_no_stamped_row_names_that_and_gives_no_empty_list(tmp_path, text, why):
    p = tmp_path / "a.txt"
    p.write_text(text)
    assert row_holes.file_holes(str(p)) == (None, why)


def test_one_row_holds_no_hole(tmp_path):
    assert row_holes.file_holes(_file(tmp_path, [0])) == ([], None)


def test_stamps_only_at_the_head_of_a_long_file_refuse(tmp_path):
    p = tmp_path / "a.txt"
    p.write_text(HEAD + _rows(range(5)) + "no stamp here\n" * 6000)
    assert row_holes.file_holes(str(p)) == (None, "no-row-stamps")


def test_a_file_that_is_not_there_is_unreadable(tmp_path):
    assert row_holes.file_holes(str(tmp_path / "none.txt")) == (None, "unreadable")


def test_a_clock_that_goes_back_refuses_and_a_small_overlap_does_not(tmp_path):
    p = _file(tmp_path, _span((0, 3600), (600, 4200)))
    assert row_holes.file_holes(p) == (None, "clock-seam")
    p = _file(tmp_path, [*range(100), *range(40, 200)], "b.txt")
    assert row_holes.file_holes(p) == ([], None), "59 s back"
    assert row_holes.file_holes(_file(tmp_path, [60, 0], "c.txt")) == ([], None), "60 s back"
    assert row_holes.file_holes(_file(tmp_path, [60.5, 0], "d.txt")) == (None, "clock-seam"), "60.5 s back"


def test_a_seam_whose_two_ends_agree_is_still_seen(tmp_path):
    """The clock goes back by one hour after one hour, so the first and the last row are 1 s apart. The
    stamps of the two ends alone would say that nothing is between them."""
    p = _file(tmp_path, [*range(3600), *range(2)])
    assert row_holes.file_holes(p) == (None, "clock-seam")


# ── the memory of a file ──────────────────────────────────────────────────────────────────────
def test_a_file_that_did_not_change_is_not_read_again(tmp_path, monkeypatch, reader):
    p = _file(tmp_path, _span((0, 600), (1200, 1800)))
    want = row_holes.file_holes(p)
    monkeypatch.setattr(row_holes, reader, lambda *a: pytest.fail("read again"))
    assert row_holes.file_holes(p) == want == ([(599.0, 1200.0)], None)


def test_a_file_that_grows_is_continued_from_its_last_row(tmp_path, monkeypatch, reader):
    p = _file(tmp_path, _span((0, 600), (1200, 1800)))
    row_holes.file_holes(p)
    froms = []
    real = getattr(row_holes, reader)
    monkeypatch.setattr(row_holes, reader, lambda fh, a, b, cut: froms.append(a[1]) or real(fh, a, b, cut))
    with open(p, "a") as fh:
        fh.write(_rows(_span((2000, 2100))))
    assert row_holes.file_holes(p) == ([(599.0, 1200.0), (1799.0, 2000.0)], None)
    assert [t - row_holes._memo[p].first_t for t in froms] == [1799.0]


def test_a_cut_that_moves_with_the_growth_reads_the_whole_file_again(tmp_path):
    """Ten rows at 10 s hold the floor of 2 s, so each step is a hole. Forty rows state the cadence."""
    p = _file(tmp_path, _span((0, 100), step=10.0))
    assert len(row_holes.file_holes(p)[0] or []) == 9
    with open(p, "a") as fh:
        fh.write(_rows(_span((100, 400), step=10.0)))
    assert row_holes.file_holes(p) == ([], None)


@pytest.mark.parametrize("change", ["first-row", "last-row", "same-size", "shorter", "inode"])
def test_a_file_that_is_no_continuation_is_read_from_its_start(tmp_path, change):
    p = _file(tmp_path, _span((0, 600), (1200, 1800)))
    row_holes.file_holes(p)
    rows = _span((0, 900), (1200, 1900))
    if change == "first-row":  # each other row of the first read is still in its place
        rows = [-100, *_span((1, 600), (1200, 1900))]
    if change == "same-size":
        rows = _span((0, 700), (1200, 1700))
    if change == "shorter":
        rows = _span((0, 300), (400, 500))
    if change == "inode":
        os.rename(p, p + ".old")
    want = {
        "shorter": [(299.0, 400.0)],
        "first-row": [(0.0, 101.0), (699.0, 1300.0)],
        "same-size": [(699.0, 1200.0)],
    }.get(change, [(899.0, 1200.0)])
    assert row_holes.file_holes(_file(tmp_path, rows)) == (want, None)


def test_the_memory_has_a_bound_and_drops_the_oldest_file(tmp_path, monkeypatch):
    monkeypatch.setattr(row_holes, "_MEMO_MAX", 2)
    ps = [_file(tmp_path, range(3), f"{i}.txt") for i in range(3)]
    for p in ps:
        row_holes.file_holes(p)
    assert list(row_holes._memo) == ps[1:]
    _file(tmp_path, range(9), "2.txt")
    row_holes.file_holes(ps[2])
    assert list(row_holes._memo) == ps[1:], "a file that is read again takes the place of its own entry"


# ── the strip ─────────────────────────────────────────────────────────────────────────────────
def test_a_span_without_its_holes():
    assert timeline._minus((10.0, 20.0), []) == [(10.0, 20.0)]
    assert timeline._minus((10.0, 20.0), [(12.0, 14.0), (15.0, 16.0)]) == [(10.0, 12.0), (14.0, 15.0), (16.0, 20.0)]
    assert timeline._minus((10.0, 20.0), [(10.0, 12.0)]) == [(12.0, 20.0)]
    assert timeline._minus((10.0, 20.0), [(18.0, 25.0)]) == [(10.0, 18.0)], "a hole past the end is cut there"
    assert timeline._minus((10.0, 20.0), [(18.0, 25.0), (30.0, 31.0)]) == [(10.0, 18.0)]
    assert timeline._minus((10.0, 20.0), [(22.0, 25.0)]) == [(10.0, 20.0)], "a hole after the end takes nothing"
    assert timeline._minus((10.0, 20.0), [(15.0, 20.0)]) == [(10.0, 15.0)], "no bar of zero length at the end"


def test_a_gap_has_its_own_name_and_the_radio_can_replace_it():
    got = timeline.name_gaps(["captured", "degraded", "idle", "idle"], ["captured", "captured", "captured", "idle"])
    assert got == ["captured", "degraded", "gap", "idle"]
    assert timeline.apply_link_states(["gap"] * 4, [0, 1, None, 0], [False, False, False, True]) == [
        "nosignal",
        "gap",
        "gap",
        "wedged",
    ]
    with pytest.raises(ValueError, match="zip"):
        timeline.name_gaps(["idle", "idle"], ["captured"])


def test_a_bucket_that_the_link_lists_do_not_reach_keeps_its_name():
    assert timeline.apply_link_states(["idle", "gap"], [0], []) == ["nosignal", "gap"]
    assert timeline.apply_link_states(["gap", "idle"], [], [True]) == ["wedged", "idle"]


def _night(tmp_path, seconds, stamp="20261106220000", day="2026-11-06", tag="ECG", t0=T0):
    nd = tmp_path / "captures" / day
    nd.mkdir(parents=True, exist_ok=True)
    p = nd / f"Polar_H10_TEST0001_{stamp}_{tag}.txt"
    p.write_text(HEAD + _rows(seconds, t0))
    end = t0.replace(tzinfo=dt.timezone.utc).timestamp() + seconds[-1]
    os.utime(p, (end, end))  # the last write is a part of the window of the night
    return str(nd)


def _strip(nd, buckets=12, streams=("ecg",), **link):
    out = timeline.build(nd, [{**DEV, "streams": list(streams)}], buckets, {"offset_sec": 0.0})
    return out["devices"][0]["streams"]["ecg"]


def test_a_hole_of_forty_minutes_is_not_captured(tmp_path):
    """RED WITHOUT THE REPAIR: the strip gave 12 captured buckets of 12."""
    st = _strip(_night(tmp_path, _span((0, 600), (3000, 3600))))
    assert st["states"] == ["captured"] * 2 + ["gap"] * 8 + ["captured"] * 2
    assert st["hole_sec"] == 2401 and st["holes_unread"] == {}
    assert st["coverage_pct"] == 100.0, "the percentage stays the span"


def test_the_link_names_the_hole_where_it_knows(tmp_path):
    nd = _night(tmp_path, _span((0, 600), (3000, 3600)))
    rows = "".join(
        f"{(T0 + dt.timedelta(seconds=s)).isoformat(timespec='milliseconds')};H10;{0 if 700 < s < 1700 else 1};-60;{DEV['address']}\n"
        for s in range(0, 3600, 30)
    )
    (tmp_path / "captures" / "2026-11-06" / "Tepna_LINK.csv").write_text(
        "Phone timestamp;device;connected;rssi_dbm;address\n" + rows
    )
    states = _strip(nd)["states"]
    assert states[:2] == ["captured"] * 2 and states[3:5] == ["nosignal"] * 2 and states[6:10] == ["gap"] * 4


def test_a_second_file_that_wrote_the_minutes_of_the_hole_fills_it(tmp_path):
    _night(tmp_path, _span((0, 600), (3000, 3600)))
    nd = _night(tmp_path, _span((0, 2400)), "20261106220500", t0=T0 + dt.timedelta(seconds=300))
    st = _strip(nd)
    assert "gap" not in st["states"][:9] and st["states"][9] == "gap", st["states"]


def test_a_file_that_states_no_holes_keeps_its_bar_and_is_counted(tmp_path):
    """A clock that went back leaves no axis for a hole. The strip shows the span, and it says so."""
    _night(tmp_path, _span((0, 600), (3000, 3600)))
    seam = [*_span((0, 1800)), *_span((900, 3600))]
    nd = _night(tmp_path, seam, "20261106220001")
    st = _strip(nd)
    assert st["holes_unread"] == {"clock-seam": 1} and st["hole_sec"] is not None
    os.remove(os.path.join(nd, "Polar_H10_TEST0001_20261106220000_ECG.txt"))
    st = _strip(nd)
    assert st["holes_unread"] == {"clock-seam": 1} and st["hole_sec"] is None
    assert "gap" not in st["states"]


def test_a_stream_with_no_file_has_no_hole_figure(tmp_path):
    nd = _night(tmp_path, _span((0, 600)))
    out = timeline.build(nd, [{**DEV, "streams": ["ecg", "acc"]}], 12, {"offset_sec": 0.0})
    acc = out["devices"][0]["streams"]["acc"]
    assert acc["hole_sec"] is None and acc["holes_unread"] == {} and set(acc["states"]) == {"idle"}


def test_two_unread_files_count_two_and_a_file_with_no_extent_counts_nowhere(tmp_path):
    def f(name, rows, **k):
        return {"file": f"Polar_H10_TEST0001_{name}_ECG.txt", "stream": "ECG", "rows": rows, "path": "/none", **k}

    files = [f("20261106220000", 60, span_sec=60.0), f("20261106230000", 60, span_sec=60.0), f("20261107000000", 5)]
    iv, read, unread = timeline.written_intervals(files, "TEST0001", "ECG", 0, 100.0)
    assert read == 0 and unread == {"unreadable": 2}
    assert iv == timeline.stream_intervals(files, "TEST0001", "ECG", 0, 100.0) and len(iv) == 2


def test_each_file_that_was_read_counts_one_also_after_a_file_with_no_extent(tmp_path):
    files = [{"file": "Polar_H10_TEST0001_20261106210000_ECG.txt", "stream": "ECG", "rows": 5, "path": "/none"}]
    for i, stamp in enumerate(("20261106220000", "20261106230000", "20261107000000")):
        t0 = T0 + dt.timedelta(hours=i)
        p = tmp_path / f"Polar_H10_TEST0001_{stamp}_ECG.txt"
        p.write_text(HEAD + _rows(range(60), t0))
        files.append({"file": p.name, "stream": "ECG", "rows": 60, "path": str(p), "span_sec": 59.0})
    iv, read, unread = timeline.written_intervals(files, "TEST0001", "ECG", 0, None)
    assert read == 3 and unread == {} and [b - a for a, b in iv] == [59.0] * 3


def test_the_hole_of_a_night_pooled_from_two_folders_is_found(tmp_path):
    """The path of a file is in its own folder, and the night of a pooled strip has two."""
    _night(tmp_path, _span((0, 600), (3000, 7100)))
    nd = _night(tmp_path, _span((0, 3600)), "20261107000000", "2026-11-07", t0=dt.datetime(2026, 11, 7))
    st = _strip(nd)
    assert st["states"][:4] == ["captured", "gap", "gap", "captured"] and st["holes_unread"] == {}, st


def test_the_hole_of_a_night_that_only_the_session_rule_pools_is_found(tmp_path):
    """This day starts at 02:00, too late for the clock test. The day before ran to 01:50, so the two are one
    session, and the files of the day before come from a second place in `build`."""
    _night(tmp_path, _span((0, 3000), (9000, 13800)))
    nd = _night(tmp_path, _span((0, 3600)), "20261107020000", "2026-11-07", t0=dt.datetime(2026, 11, 7, 2))
    st = _strip(nd)
    assert st["states"][:7] == ["captured"] * 2 + ["gap"] * 4 + ["captured"] and st["holes_unread"] == {}, st
