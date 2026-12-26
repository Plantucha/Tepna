# tepna-capture — tests/test_journal_line.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The journal line's grammar has ONE owner, so its zone arithmetic is pinned here.

Row `2026-10-20-ble-backoff-rate-is-drawn-as-a-level-not-a-curve`. `journal_line.stamp_of` was
extracted from `mem_series` when `ble_series` became the second reader of that line, and the
extraction put four mutants over the zone arithmetic on a diff for the first time. Every one of them
survived: both series modules read the daemon's own journal, which stamps `Z`, so no test had ever
asked what a positive zone with a two-digit hour and non-zero minutes does.

Clock Contract §1: `tMs` is the stamp's components encoded as if UTC, so it does NOT move with the
zone. The zone travels beside it as `offsetMin`, which is the only field a zone may change."""

import datetime as _dt
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import journal_line  # noqa: E402

PREFIX, SUFFIX = "2026-01-02T03:04:05", " synthbox tepna-capture[7]: INFO ble: since last line "
AS_WRITTEN = 1767323045000  # Date.UTC(2026, 0, 2, 3, 4, 5) — the components, not an instant


def test_a_zone_moves_offsetMin_and_never_tMs():
    east = journal_line.stamp_of(PREFIX + "+10:30" + SUFFIX)
    west = journal_line.stamp_of(PREFIX + "-10:30" + SUFFIX)
    assert east["offsetMin"] == 630, "east of UTC is POSITIVE minutes, and the hour is two digits"
    assert west["offsetMin"] == -630, "the sign is the zone's own, read from its first character"
    assert east["tMs"] == west["tMs"] == AS_WRITTEN, "floating: the components are the truth"


def test_the_zone_reads_the_same_without_its_colon():
    assert journal_line.stamp_of(PREFIX + "+1030" + SUFFIX)["offsetMin"] == 630


def test_Z_is_zero_and_an_absent_zone_is_None():
    """`0` and `None` are different answers: one declared UTC, the other declared nothing (§∅)."""
    assert journal_line.stamp_of(PREFIX + "Z" + SUFFIX)["offsetMin"] == 0
    assert journal_line.stamp_of(PREFIX + SUFFIX)["offsetMin"] is None


def test_fractional_seconds_reach_tMs_with_either_separator():
    assert journal_line.stamp_of(PREFIX + ".250Z" + SUFFIX)["tMs"] == AS_WRITTEN + 250
    assert journal_line.stamp_of(PREFIX + ",250Z" + SUFFIX)["tMs"] == AS_WRITTEN + 250


def test_the_pid_is_the_identity_the_series_segments_on():
    assert journal_line.stamp_of(PREFIX + "Z" + SUFFIX)["pid"] == 7


def test_a_line_with_no_journal_prefix_is_None():
    assert journal_line.stamp_of("INFO ble: since last line backoff rate AA 1/h over 60 min") is None
    assert journal_line.stamp_of("2026-01-02T03:04:05Z synthbox tepna-capture: no pid here") is None


# ── THE SECOND GRAMMAR: a BARE ISO stamp, which is what the heap probe writes ────────────────────────
# Row `2026-09-25-heap-growth-is-json-retention-not-a-buffer-leak`. `heap_series` compares the probe's
# rows against this journal's series, so both axes must come out of ONE encoder — an age or a span
# computed with a second one is a figure across two axes.
def test_a_bare_iso_stamp_with_no_zone_reads_its_components_verbatim():
    got = journal_line.stamp_iso("2026-11-03T12:00:00")
    assert got == {"tMs": journal_line.floating_ms(_dt.datetime(2026, 11, 3, 12, 0, 0)), "offsetMin": None}


def test_a_declared_zone_travels_beside_tMs_and_never_moves_it():
    naive = journal_line.stamp_iso("2026-11-03T12:00:00")["tMs"]
    assert journal_line.stamp_iso("2026-11-03T12:00:00Z") == {"tMs": naive, "offsetMin": 0}
    assert journal_line.stamp_iso("2026-11-03T12:00:00+02:00") == {"tMs": naive, "offsetMin": 120}
    assert journal_line.stamp_iso("2026-11-03T12:00:00-0330") == {"tMs": naive, "offsetMin": -210}


def test_a_stamp_this_grammar_does_not_know_is_None_rather_than_the_time_of_the_read():
    for bad in ("", "whenever", "03/11/2026 12:00:00", "2026-11-03 12:00:00"):
        assert journal_line.stamp_iso(bad) is None


def test_a_shape_that_is_not_a_calendar_day_is_refused():
    """§2 rule 7: the components are range-validated, so a legal shape is not a legal instant."""
    assert journal_line.stamp_iso("2026-02-30T00:00:00") is None
    assert journal_line.stamp_iso("2026-11-03T25:00:00") is None


def test_the_two_grammars_agree_on_one_instant():
    """The reason the second grammar lives here: one encoder, so the two series share an axis."""
    line = "2026-11-03T12:00:00+02:00 synthbox tepna-capture[7]: INFO mem: VmRSS 1 kB"
    assert journal_line.stamp_of(line)["tMs"] == journal_line.stamp_iso("2026-11-03T12:00:00+02:00")["tMs"]


def test_a_journal_prefix_that_is_not_a_calendar_day_reads_absent_and_never_raises():
    """§2 rule 7 holds for the journal grammar too: the line is absent, the same as `stamp_iso` reads it."""
    assert journal_line.stamp_of("2026-02-30T00:00:00Z" + SUFFIX) is None
    assert journal_line.stamp_of("2026-01-02T24:30:00Z" + SUFFIX) is None
    assert journal_line.stamp_of(PREFIX + "Z" + SUFFIX) is not None, "a real day still reads"


def _pt(t_min, off):
    return {"tMs": t_min * 60000, "offsetMin": off}


def test_place_puts_all_segments_on_the_zone_of_the_first_point():
    """A restart inside the repeated hour: the second process must stand AFTER the first in the picture."""
    segs = [{"points": [_pt(130, 120)]}, {"points": [_pt(100, 60)]}]
    assert journal_line.place(segs) == {"name": "instant", "key": "axisMs", "offsetMin": 120}
    assert [s["points"][0]["axisMs"] for s in segs] == [130 * 60000, 160 * 60000]


def test_place_is_the_civil_time_when_the_zone_does_not_change():
    segs = [{"points": [_pt(20, -240), _pt(10, -240)]}]
    journal_line.place(segs)
    assert [p["axisMs"] for p in segs[0]["points"]] == [p["tMs"] for p in segs[0]["points"]] == [600000, 1200000]


def test_place_stays_civil_when_one_point_declared_no_zone():
    """The distance of that point to the others is not known, so no point is moved."""
    segs = [{"points": [_pt(20, 0), _pt(10, None)]}, {"points": [_pt(5, 60)]}]
    assert journal_line.place(segs) == {"name": "civil", "key": "axisMs", "offsetMin": None}
    assert [p["axisMs"] // 60000 for s in segs for p in s["points"]] == [10, 20, 5]


def test_place_names_no_axis_when_there_is_no_point():
    assert journal_line.place([]) is None
    assert journal_line.place([{"points": []}]) is None


def test_place_keeps_the_journal_order_of_two_lines_of_one_second():
    segs = [{"points": [dict(_pt(1, 0), n=1), dict(_pt(1, 0), n=2)]}]
    journal_line.place(segs)
    assert [p["n"] for p in segs[0]["points"]] == [1, 2]
