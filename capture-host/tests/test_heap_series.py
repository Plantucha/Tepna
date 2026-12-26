# tepna-capture — tests/test_heap_series.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The heap probe's rows, on the same axis as the memory journal.

Row `2026-09-25-heap-growth-is-json-retention-not-a-buffer-leak`. The stall was argued over two
quantities that were never measured over one interval: the journal's `RssAnon` at ~21 MB/h and the
probe's `traced_bytes` at +9.2 MiB/h. The writer already put both in one row; nothing read the file.

What these tests pin, in the order each could silently rot:
  · §∅ — an absent or unparseable probe file gives `points: None` and a named reason, NEVER `[]`,
    because an empty list says the probe ran and recorded nothing, which is the opposite finding;
  · a rate needs an interval that streamed, and the flag of the SECOND row says so: the probe waits,
    watching capture, and then takes the snapshot, so a row's flag is about the interval that ends at
    it. An uncovered interval is `NOT_APPLICABLE` with its figures `None`, never a flat rate presented
    as a measurement. (Until 2026-12-26 the rule here was "two rows that both streamed". It refused
    the first interval after a quiet one, which did stream.);
  · a pair whose two rows are not neighbours in the file is `NOT_APPLICABLE` with its own reason: the
    flag of the second row covers only the part after the row written directly before it;
  · a run that stopped itself before its first row gives its age from `stopped.at`, and says so;
  · a figure the row carried as `null` stays `None` through the rate and is NAMED in `absent`;
  · the file's own age travels with the series, because the probe last ran 2026-09-25 and a series
    drawn without its age reads as tonight;
  · the writer's filename and RSS keys are PINNED to this reader's copies: a reader looking at the
    wrong name reports an absent file, which reads exactly like a probe that never ran."""

import datetime as _dt
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import capture  # noqa: E402
import heap_series  # noqa: E402

NOW = _dt.datetime(2026, 11, 3, 14, 0, 0)


def _row(at="2026-11-03T12:00:00", traced=1000, anon=100, covered=True, **over):
    row = {
        "at": at,
        "traced_bytes": traced,
        "traced_peak_bytes": (traced or 0) + 7,
        "gc_tracked_objects": 42,
        "rss_kb": {"VmRSS": 300, "RssAnon": anon, "RssFile": 20, "VmSwap": 0},
        "covered_capture": covered,
        "status": "OK" if covered else "NOT_APPLICABLE",
        "reason": None if covered else "nothing streamed during this interval",
    }
    row.update(over)
    return row


def _pts(*rows):
    """The points `series` builds, each with its row's place in the file, which `rates` reads."""
    return heap_series.series({"rows": list(rows)})["points"]


# ── THE DRIFT PINS ───────────────────────────────────────────────────────────────────────────────────
def test_the_reader_and_the_writer_name_the_same_file_and_the_same_rss_keys():
    """Two copies of a name are two places the axis drifts apart, and the symptom is a false absence."""
    assert heap_series.PROBE_NAME == capture.HEAP_PROBE_NAME
    assert heap_series.RSS_KEYS == capture._RSS_KEYS
    assert heap_series.probe_path("/srv/tepna") == os.path.join("/srv/tepna", "captures", capture.HEAP_PROBE_NAME)


# ── ONE ROW → ONE POINT ──────────────────────────────────────────────────────────────────────────────
def test_a_row_becomes_a_point_on_the_floating_axis():
    p = heap_series.probe_point(_row())
    assert p["tMs"] == 1793707200000 and p["offsetMin"] is None  # 2026-11-03T12:00:00 as if UTC
    assert p["traced_bytes"] == 1000 and p["rss_kb"]["RssAnon"] == 100
    # Every published figure, read back from the row that carried it: a figure no test reads is a
    # figure the reader may be taking from the wrong key, and both of these are levels, not deltas.
    assert p["traced_peak_bytes"] == 1007 and p["gc_tracked_objects"] == 42
    assert p["covered_capture"] is True and p["status"] == "OK"


def test_a_row_this_cannot_stamp_is_dropped_rather_than_placed_at_the_time_of_the_read():
    assert heap_series.probe_point(_row(at="whenever")) is None
    assert heap_series.probe_point(_row(at="2026-02-30T00:00:00")) is None  # a shape, not a calendar day
    assert heap_series.probe_point("not a row") is None
    assert heap_series.probe_point(_row(at=None)) is None  # a row that never stamped itself


def test_a_figure_the_row_did_not_carry_is_None_and_never_zero():
    p = heap_series.probe_point(_row(traced=None, rss_kb="not a dict", covered_capture="maybe", status=7, reason=7))
    assert p["traced_bytes"] is None and p["rss_kb"] is None
    assert p["covered_capture"] is None and p["status"] is None and p["reason"] is None


def test_the_row_own_reason_travels_with_the_point():
    """The row says why it recorded nothing, and a point that drops it leaves the reader to guess."""
    p = heap_series.probe_point(_row(covered=False))
    assert p["reason"] == "nothing streamed during this interval" and p["status"] == "NOT_APPLICABLE"


def test_a_boolean_is_not_a_byte_count():
    """`True` is an `int` in Python, so a naive isinstance check reads it as one traced byte."""
    assert heap_series.probe_point(_row(traced=True))["traced_bytes"] is None


# ── THE RATES: BOTH QUANTITIES OVER ONE INTERVAL ─────────────────────────────────────────────────────
def test_both_rates_are_read_over_the_same_span():
    """The point of the row: one interval, both quantities, so each is finally evidence about the other."""
    pts = _pts(
        _row(at="2026-11-03T12:00:00", traced=1_000_000, anon=100),
        _row(at="2026-11-03T13:00:00", traced=10_600_000, anon=21100),
    )
    (pair,) = heap_series.rates(pts)
    assert pair["spanMs"] == 3600000 and pair["status"] == "OK" and pair["reason"] is None
    assert pair["traced_bytes_per_hour"] == 9600000.0 and pair["rss_anon_kb_per_hour"] == 21000.0
    assert pair["absent"] == []


def test_a_rate_keeps_three_decimals_so_a_slow_interval_is_not_rounded_to_a_whole_unit():
    """A 1-byte rise over 7 s is 514.286 B/h. Rounded to a whole number it reads as 514 — and the
    probe's own finding was 9.2 MiB/h against a 21 MB/h journal, a comparison the third decimal of a
    short interval is exactly what carries."""
    pts = _pts(
        _row(at="2026-11-03T12:00:00", traced=1000, anon=100),
        _row(at="2026-11-03T12:00:07", traced=1001, anon=101),
    )
    (pair,) = heap_series.rates(pts)
    assert pair["spanMs"] == 7000 and pair["status"] == "OK"
    assert pair["traced_bytes_per_hour"] == 514.286 and pair["rss_anon_kb_per_hour"] == 514.286


def test_a_one_millisecond_span_is_still_a_span():
    """The refusal is a zero or negative span, not a short one: the boundary sits at 0."""
    pts = _pts(
        _row(at="2026-11-03T12:00:00.000", traced=1000, anon=100),
        _row(at="2026-11-03T12:00:00.001", traced=1001, anon=101),
    )
    (pair,) = heap_series.rates(pts)
    assert pair["spanMs"] == 1 and pair["status"] == "OK" and pair["reason"] is None
    assert pair["traced_bytes_per_hour"] == 3600000.0 and pair["rss_anon_kb_per_hour"] == 3600000.0


def test_an_interval_that_did_not_stream_is_NOT_APPLICABLE_rather_than_a_flat_rate():
    pts = _pts(
        _row(at="2026-11-03T12:00:00"),
        _row(at="2026-11-03T13:00:00", traced=9999, covered=False),
    )
    (pair,) = heap_series.rates(pts)
    assert pair["status"] == "NOT_APPLICABLE" and "absence of capture" in pair["reason"]
    # The refusal still has to say WHICH interval it is about, so the endpoints survive the branch.
    assert pair["fromTMs"] == 1793707200000 and pair["toTMs"] == 1793710800000 and pair["spanMs"] == 3600000
    assert pair["traced_bytes_per_hour"] is None and pair["rss_anon_kb_per_hour"] is None
    assert pair["absent"] == ["traced_bytes_per_hour", "rss_anon_kb_per_hour"]


def test_PLANT_the_flag_of_the_second_row_decides_and_the_first_rows_flag_is_about_the_interval_before():
    """The writer waits, watching capture, and then takes the snapshot. So the flag of a row is about
    the interval that ENDS at it. Flags false, true, true: both intervals streamed, and the old rule
    ("both rows streamed") refused the first one for the quiet time BEFORE it."""
    pts = _pts(
        _row(at="2026-11-03T12:00:00", traced=1_000_000, anon=100, covered=False),
        _row(at="2026-11-03T13:00:00", traced=10_600_000, anon=21100),
        _row(at="2026-11-03T14:00:00", traced=10_600_500, anon=21200),
    )
    first, second = heap_series.rates(pts)
    assert first["status"] == "OK" and first["reason"] is None
    assert first["traced_bytes_per_hour"] == 9600000.0 and first["rss_anon_kb_per_hour"] == 21000.0
    assert second["status"] == "OK" and second["traced_bytes_per_hour"] == 500.0
    # The control, same figures with every flag true: the same two answers.
    clean = _pts(
        _row(at="2026-11-03T12:00:00", traced=1_000_000, anon=100),
        _row(at="2026-11-03T13:00:00", traced=10_600_000, anon=21100),
        _row(at="2026-11-03T14:00:00", traced=10_600_500, anon=21200),
    )
    assert heap_series.rates(clean) == [first, second]


def test_a_second_row_that_did_not_say_is_not_a_licence_and_a_first_row_that_did_not_say_refuses_nothing():
    """An older row carries no flag. As the second row it gives no licence; as the first it has no say."""
    silent_second = _pts(_row(at="2026-11-03T12:00:00"), _row(at="2026-11-03T13:00:00", covered_capture=None))
    assert heap_series.rates(silent_second)[0]["status"] == "NOT_APPLICABLE"
    silent_first = _pts(_row(at="2026-11-03T12:00:00", covered_capture=None), _row(at="2026-11-03T13:00:00"))
    assert heap_series.rates(silent_first)[0]["status"] == "OK"


def test_PLANT_a_pair_across_a_row_with_no_readable_stamp_gives_no_rate_and_says_why():
    """Two good rows with an unreadable row between them. The flag of the last row covers only the
    part after the unreadable row, so nothing vouches for the part before it."""
    pts = _pts(
        _row(at="2026-11-03T12:00:00", traced=1_000_000, anon=100),
        _row(at="nonsense"),
        _row(at="2026-11-03T13:00:00", traced=10_600_000, anon=21100),
    )
    (pair,) = heap_series.rates(pts)
    assert pair["status"] == "NOT_APPLICABLE" and "not neighbours in the file" in pair["reason"]
    assert "absence of capture" not in pair["reason"]  # its OWN reason, not the one of a quiet interval
    assert pair["fromTMs"] == 1793707200000 and pair["toTMs"] == 1793710800000 and pair["spanMs"] == 3600000
    assert pair["traced_bytes_per_hour"] is None and pair["rss_anon_kb_per_hour"] is None
    assert pair["absent"] == ["traced_bytes_per_hour", "rss_anon_kb_per_hour"]
    # The control: the same two rows with nothing between them are one measured interval.
    (clean,) = heap_series.rates(
        _pts(
            _row(at="2026-11-03T12:00:00", traced=1_000_000, anon=100),
            _row(at="2026-11-03T13:00:00", traced=10_600_000, anon=21100),
        )
    )
    assert clean["status"] == "OK" and clean["traced_bytes_per_hour"] == 9600000.0


def test_two_rows_whose_stamps_run_against_the_order_of_writing_give_no_rate():
    """The second row was written FIRST. Its flag is about the interval before it, not about this pair."""
    pts = _pts(_row(at="2026-11-03T13:00:00"), _row(at="2026-11-03T12:00:00"))
    assert [p["row"] for p in pts] == [1, 0]
    (pair,) = heap_series.rates(pts)
    assert pair["spanMs"] == 3600000 and pair["status"] == "NOT_APPLICABLE"
    assert "not neighbours in the file" in pair["reason"]


def test_two_rows_at_one_stamp_give_no_rate():
    pts = [heap_series.probe_point(_row()), heap_series.probe_point(_row())]
    (pair,) = heap_series.rates(pts)
    assert pair["spanMs"] == 0 and pair["status"] == "NOT_APPLICABLE" and "zero or negative span" in pair["reason"]


def test_an_absent_figure_is_named_rather_than_counted_as_no_growth():
    pts = _pts(_row(at="2026-11-03T12:00:00", traced=None), _row(at="2026-11-03T13:00:00", rss_kb=None))
    (pair,) = heap_series.rates(pts)
    assert pair["status"] == "OK"  # the interval applied; the figures are what is absent
    assert pair["traced_bytes_per_hour"] is None and pair["rss_anon_kb_per_hour"] is None
    assert pair["absent"] == ["traced_bytes_per_hour", "rss_anon_kb_per_hour"]


def test_one_point_is_no_pair():
    assert heap_series.rates([heap_series.probe_point(_row())]) == []


# ── THE DOCUMENT ─────────────────────────────────────────────────────────────────────────────────────
def test_points_come_back_in_time_order_and_unreadable_rows_are_counted():
    out = heap_series.series(
        {"rows": [_row(at="2026-11-03T13:00:00"), _row(at="nonsense"), _row(at="2026-11-03T12:00:00")]}
    )
    assert [p["tMs"] for p in out["points"]] == [1793707200000, 1793710800000]
    # Each point says which row of the file it is, so the hole an unreadable row leaves is visible.
    assert [p["row"] for p in out["points"]] == [2, 0]
    assert out["rowsUnreadable"] == 1 and out["schema"] == "tepna.heap-series/1"
    assert out["shapes"]["traced_bytes"] == "level"


def test_a_document_with_no_rows_list_is_not_an_empty_series():
    for doc in ({"schema": "tepna.heap-probe/1"}, {"rows": "later"}, "not a document"):
        out = heap_series.series(doc)
        assert out["points"] is None and out["rates"] is None and out["rowsUnreadable"] is None
        assert "not an empty series" in out["reason"]


# ── THE READ, AND THE FILE'S OWN STATE ───────────────────────────────────────────────────────────────
def test_the_series_carries_the_file_age_so_a_stale_probe_is_never_drawn_as_tonight(tmp_path):
    f = tmp_path / capture.HEAP_PROBE_NAME
    f.write_text(json.dumps({"schema": "tepna.heap-probe/1", "rows": [_row(at="2026-11-03T12:00:00")]}))
    out = heap_series.read_heap_series(str(f), now=NOW)
    assert out["file"]["state"] == "read" and out["file"]["reason"] is None
    assert out["file"]["lastRunTMs"] == 1793707200000 and out["file"]["ageHours"] == 2.0
    assert out["file"]["ageFrom"] == "rows"
    assert len(out["points"]) == 1


def test_the_age_keeps_two_decimals_so_a_fresh_probe_is_not_rounded_to_a_whole_hour(tmp_path):
    """2 h 00 m 25 s is 2.01 h. As a whole number it reads 2.00 — and the question this age answers is
    whether the file is tonight's, which is decided in minutes near the boundary."""
    f = tmp_path / capture.HEAP_PROBE_NAME
    f.write_text(json.dumps({"rows": [_row(at="2026-11-03T11:59:35")]}))
    out = heap_series.read_heap_series(str(f), now=NOW)
    assert out["file"]["ageHours"] == 2.01


def test_a_file_with_no_readable_row_has_no_age_rather_than_an_age_of_zero(tmp_path):
    f = tmp_path / capture.HEAP_PROBE_NAME
    f.write_text(json.dumps({"rows": [_row(at="nonsense")]}))
    out = heap_series.read_heap_series(str(f), now=NOW)
    assert out["points"] == [] and out["rowsUnreadable"] == 1
    assert out["file"]["lastRunTMs"] is None and out["file"]["ageHours"] is None
    assert out["file"]["ageFrom"] is None


def _read_doc(tmp_path, doc):
    f = tmp_path / capture.HEAP_PROBE_NAME
    f.write_text(json.dumps(doc))
    return heap_series.read_heap_series(str(f), now=NOW)


def test_PLANT_a_run_that_stopped_before_its_first_row_has_the_age_of_its_stop_record(tmp_path):
    """The probe halts on a stall count and writes `stopped` with the rows so far, which can be none.
    That run still ran. With no age, a reader takes a halt of two hours ago for a probe of no known date."""
    halt = {"at": "2026-11-03T12:00:00", "reason": "capture-stalls", "limit": 3, "stalls": {"ring": 3}}
    out = _read_doc(tmp_path, {"rows": [], "stopped": halt})
    assert out["points"] == [] and out["file"]["state"] == "read"
    assert out["file"]["lastRunTMs"] == 1793707200000 and out["file"]["ageHours"] == 2.0
    assert out["file"]["ageFrom"] == "stopped"
    # Rows that carry no readable stamp are no points either, and the stop record still dates the run.
    out = _read_doc(tmp_path, {"rows": [_row(at="nonsense")], "stopped": halt})
    assert out["rowsUnreadable"] == 1 and out["file"]["ageHours"] == 2.0 and out["file"]["ageFrom"] == "stopped"


def test_a_stop_record_with_no_readable_stamp_gives_no_age(tmp_path):
    """§∅: the age stays null. It is never the time of the read, and never zero."""
    for halt in ({"at": "whenever"}, {"reason": "capture-stalls"}, "halted", None):
        out = _read_doc(tmp_path, {"rows": [], "stopped": halt})
        assert out["file"]["lastRunTMs"] is None and out["file"]["ageHours"] is None, halt
        assert out["file"]["ageFrom"] is None, halt


def test_a_file_with_points_takes_its_age_from_the_last_snapshot_and_not_from_the_stop(tmp_path):
    """The control for the plant above: a later stop record does not move the age of a file with rows."""
    halt = {"at": "2026-11-03T13:00:00", "reason": "capture-stalls"}
    out = _read_doc(tmp_path, {"rows": [_row(at="2026-11-03T12:00:00")], "stopped": halt})
    assert out["file"]["lastRunTMs"] == 1793707200000 and out["file"]["ageHours"] == 2.0
    assert out["file"]["ageFrom"] == "rows" and out["stopped"] == halt


def test_an_absent_probe_is_absent_and_not_an_empty_series(tmp_path):
    out = heap_series.read_heap_series(str(tmp_path / "never-written.json"))
    assert out["file"]["state"] == "absent" and "opt-in on the box" in out["file"]["reason"]
    assert out["points"] is None and out["rates"] is None and out["reason"] == out["file"]["reason"]


def test_a_file_that_cannot_be_read_says_so(tmp_path):
    def boom(_path):
        raise PermissionError("nope")

    out = heap_series.read_heap_series(str(tmp_path / "x.json"), read=boom)
    assert out["file"]["state"] == "unreadable" and "PermissionError" in out["file"]["reason"]
    assert out["points"] is None


def test_a_file_that_is_not_JSON_is_unreadable_rather_than_empty(tmp_path):
    f = tmp_path / capture.HEAP_PROBE_NAME
    f.write_text("{not json")
    out = heap_series.read_heap_series(str(f))
    assert out["file"]["state"] == "unreadable" and "not JSON" in out["file"]["reason"]
    # The reason names the exception the read actually raised. A borrowed name is a borrowed diagnosis.
    assert "JSONDecodeError" in out["file"]["reason"]
    assert out["points"] is None and out["file"]["ageHours"] is None


def test_the_probe_is_decoded_as_UTF_8_and_never_as_whatever_the_box_locale_says(tmp_path):
    """The read takes BYTES and `json.loads` decodes UTF-8 per RFC 8259, so the same file reads the
    same way under any locale — and a byte that is not UTF-8 lands in `unreadable`, named."""
    f = tmp_path / capture.HEAP_PROBE_NAME
    f.write_bytes(b'{"rows": [{"at": "2026-11-03T12:00:00", "reason": "caf\xe9"}]}')
    assert isinstance(heap_series._read(str(f)), bytes)
    out = heap_series.read_heap_series(str(f))
    assert out["file"]["state"] == "unreadable" and "UnicodeDecodeError" in out["file"]["reason"]
    assert out["points"] is None


def test_the_age_is_read_against_the_wall_clock_when_no_reference_is_given(tmp_path):
    """The default path, so the one call a monitor makes is the one the tests exercise."""
    f = tmp_path / capture.HEAP_PROBE_NAME
    f.write_text(json.dumps({"rows": [_row(at=_dt.datetime.now().isoformat(timespec="seconds"))]}))
    out = heap_series.read_heap_series(str(f))
    assert out["file"]["ageHours"] is not None and abs(out["file"]["ageHours"]) < 0.1


def test_the_series_carries_why_a_run_ended_early():
    """A short series and a run that stopped itself look the same without this. An older file never said."""
    halt = {"at": "2026-12-23T01:00:00", "reason": "capture-stalls", "limit": 3, "stalls": {"ring": 3}}
    assert heap_series.series({"rows": [], "stopped": halt})["stopped"] == halt
    assert heap_series.series({"rows": []})["stopped"] is None
    assert heap_series.series({})["stopped"] is None


def test_the_series_carries_the_planned_count_and_never_a_guess(tmp_path):
    """Rows short of the plan with no `stopped` is an open run or a daemon stop. An older file never said
    how many it planned, and a file nobody could read did not either: each is None, not the row count."""
    assert heap_series.series({"rows": [_row()], "snapshots_planned": 4})["snapshotsPlanned"] == 4
    assert heap_series.series({"rows": [_row()]})["snapshotsPlanned"] is None
    assert heap_series.series({})["snapshotsPlanned"] is None
    assert heap_series.read_heap_series(str(tmp_path / "absent.json"))["snapshotsPlanned"] is None


def test_a_file_nobody_could_read_gives_the_whole_shape_of_a_series(tmp_path):
    """A consumer looks each key up, so a renamed key reads as an absent figure on this path alone."""
    path = str(tmp_path / "absent.json")
    out = heap_series.read_heap_series(path)
    reason = out["file"]["reason"]
    assert reason.startswith("no probe file at this path")
    assert out == {
        "schema": heap_series.SCHEMA,
        "shapes": heap_series.SHAPES,
        "axis": {"name": "capture", "key": "tMs", "offsetMin": None},
        "points": None,
        "rates": None,
        "rowsUnreadable": None,
        "stopped": None,
        "snapshotsPlanned": None,
        "reason": reason,
        "file": {
            "state": "absent",
            "path": path,
            "reason": reason,
            "lastRunTMs": None,
            "ageHours": None,
            "ageFrom": None,
        },
    }
    assert set(heap_series.series({})) == set(out) - {"file"}
