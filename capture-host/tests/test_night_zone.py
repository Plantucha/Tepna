# tepna-capture — tests/test_night_zone.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# THE NIGHT STATES THE ZONE THAT WROTE IT (owner, 2026-12-04; brief VIGIL-ZONE-TRAVELS, unit TZ-1).
# The box records in the local zone of wherever it is, so the zone is a fact about the NIGHT and never
# about the machine that reads it later. Two readers, one in `UTC` and one in `Asia/Tokyo`, must
# resolve one night's fall-back hour the same way the box wrote it.
#
# The offset column cannot carry that. `-18000` names one instant's offset, and the question "did this
# 01:30 label name two instants" needs the zone's RULES. A rule set has a name, so the name ships.

import datetime as dt
import os
import time

import nightqc
import writers
from zoneinfo import ZoneInfo

NY = "America/New_York"
TOKYO = "Asia/Tokyo"
ZONEINFO = "/usr/share/zoneinfo"


def _starts(root: str, when: dt.datetime, cells: list[str]) -> str:
    """Write a STARTS sidecar by hand, so a test can plant a row shape the writer no longer emits."""
    ndir = writers.night_dir(root, when)
    os.makedirs(ndir, exist_ok=True)
    path = os.path.join(ndir, writers.STARTS_NAME)
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(writers._STARTS_HEADER)
        for row in cells:
            fh.write(row + "\n")
    return ndir


# ── the writer side ───────────────────────────────────────────────────────────


def test_the_host_zone_NAME_comes_from_the_localtime_link(tmp_path):
    """`/etc/localtime` is the state glibc resolves local time through, and its target names the zone.
    A relative target answers too, because that is how some images link it."""
    link = tmp_path / "localtime"
    link.symlink_to(f"{ZONEINFO}/{NY}")
    assert writers.host_zone_name(str(link), str(tmp_path / "nothing")) == NY
    rel = tmp_path / "rel"
    rel.symlink_to(f"../usr/share/zoneinfo/{TOKYO}")
    assert writers.host_zone_name(str(rel), str(tmp_path / "nothing")) == TOKYO


def test_a_box_that_writes_the_zone_FILE_answers_too(tmp_path):
    """No link, a `/etc/timezone` file: the name is still stated and still read."""
    zfile = tmp_path / "timezone"
    zfile.write_text(f"{TOKYO}\n", encoding="utf-8")
    assert writers.host_zone_name(str(tmp_path / "absent-link"), str(zfile)) == TOKYO


def test_a_LINK_THAT_NAMES_NO_ZONE_falls_through_to_the_file(tmp_path):
    """A link outside the zoneinfo tree states nothing, and so does a link whose name is empty. Both
    fall through rather than reporting the target text as a zone."""
    odd = tmp_path / "odd"
    odd.symlink_to(tmp_path / "somewhere-else")
    zfile = tmp_path / "timezone"
    zfile.write_text(f"{NY}\n", encoding="utf-8")
    assert writers.host_zone_name(str(odd), str(zfile)) == NY
    bare = tmp_path / "bare"
    bare.symlink_to(f"{ZONEINFO}/")
    assert writers.host_zone_name(str(bare), str(zfile)) == NY


def test_a_HOST_THAT_NAMES_NO_ZONE_answers_None_and_never_UTC(tmp_path):
    """∅ `UTC` is a real zone, so a box that cannot say which zone it runs in must not say that one.
    An absent link and an absent file give `None`; an EMPTY file gives `None` too."""
    assert writers.host_zone_name(str(tmp_path / "no-link"), str(tmp_path / "no-file")) is None
    blank = tmp_path / "blank"
    blank.write_text("\n", encoding="utf-8")
    assert writers.host_zone_name(str(tmp_path / "no-link"), str(blank)) is None


def test_a_session_RECORDS_THE_ZONE_NAME_in_the_tz_column(tmp_path, monkeypatch):
    """The name rides the row the daemon already writes at session open, appended after the offset."""
    monkeypatch.setattr(writers, "host_zone_name", lambda: TOKYO)
    when = dt.datetime(2026, 8, 15, 22, 10, 0)
    assert writers.append_daemon_start(str(tmp_path), when, pid=7, git="abc", dirty=False, adapter="hci0")
    path = os.path.join(writers.night_dir(str(tmp_path), when), writers.STARTS_NAME)
    lines = [ln for ln in open(path, encoding="utf-8").read().splitlines() if ln.strip()]
    head = lines[0].split(";")
    assert head[-1] == "tz"
    assert lines[1].split(";")[head.index("tz")] == TOKYO


def test_a_box_with_no_zone_leaves_the_cell_BLANK(tmp_path, monkeypatch):
    """∅ Blank is the absence. A reader of a blank cell knows the writer could not say."""
    monkeypatch.setattr(writers, "host_zone_name", lambda: None)
    when = dt.datetime(2026, 8, 15, 22, 10, 0)
    assert writers.append_daemon_start(str(tmp_path), when, pid=7, git="abc", dirty=False, adapter="hci0")
    path = os.path.join(writers.night_dir(str(tmp_path), when), writers.STARTS_NAME)
    row = open(path, encoding="utf-8").read().splitlines()[1].split(";")
    assert row[-1] == ""
    assert nightqc.night_zone(writers.night_dir(str(tmp_path), when)) == (None, "absent")


# ── the reader side ───────────────────────────────────────────────────────────


def test_the_night_STATES_its_zone_and_the_reader_reads_it(tmp_path, monkeypatch):
    """One name in the sidecar is the answer, and `stated` is the reason a caller can report."""
    monkeypatch.delenv("TEPNA_CAPTURE_TZ", raising=False)
    when = dt.datetime(2026, 11, 1, 23, 0, 0)
    ndir = _starts(str(tmp_path), when, [f"2026-11-01T23:00:00.000;1;abc;no;hci0;-14400;{NY}"])
    zone, why = nightqc.night_zone(ndir)
    assert (str(zone), why) == (NY, "stated")


def test_the_STATED_zone_WINS_over_the_configured_one(tmp_path, monkeypatch):
    """A night carries its own zone, and a deployment setting cannot overrule the night that wrote it.
    The box travels, so the configured name is the stale one."""
    monkeypatch.setenv("TEPNA_CAPTURE_TZ", TOKYO)
    when = dt.datetime(2026, 11, 1, 23, 0, 0)
    ndir = _starts(str(tmp_path), when, [f"2026-11-01T23:00:00.000;1;abc;no;hci0;-14400;{NY}"])
    assert str(nightqc.night_zone(ndir)[0]) == NY


def test_a_night_OLDER_THAN_THE_COLUMN_takes_the_configured_zone(tmp_path, monkeypatch):
    """A six-cell row predates this column, so it states no zone. The deployment answers for it, and
    the reason says which road gave the answer."""
    monkeypatch.setenv("TEPNA_CAPTURE_TZ", NY)
    when = dt.datetime(2026, 9, 1, 23, 0, 0)
    ndir = _starts(str(tmp_path), when, ["2026-09-01T23:00:00.000;1;abc;no;hci0;-14400"])
    zone, why = nightqc.night_zone(ndir)
    assert (str(zone), why) == (NY, "configured")


def test_NO_SIDECAR_and_no_configuration_name_NO_zone(tmp_path, monkeypatch):
    """∅ Absence is null. A night with no sidecar did not record UTC, it did not say."""
    monkeypatch.delenv("TEPNA_CAPTURE_TZ", raising=False)
    assert nightqc.night_zone(str(tmp_path / "no-such-night")) == (None, "no-sidecar")
    monkeypatch.setenv("TEPNA_CAPTURE_TZ", NY)
    zone, why = nightqc.night_zone(str(tmp_path / "no-such-night"))
    assert (str(zone), why) == (NY, "configured")


def test_TWO_ZONES_IN_ONE_NIGHT_refuse_and_borrow_nothing(tmp_path, monkeypatch):
    """A travelling box crossed a zone change mid-night, so no single zone describes the night. The
    reader REFUSES with its own reason, and the configured zone does not paper over it — a fall-back
    would answer with a zone the night itself contradicts."""
    monkeypatch.setenv("TEPNA_CAPTURE_TZ", NY)
    when = dt.datetime(2026, 11, 1, 23, 0, 0)
    ndir = _starts(
        str(tmp_path),
        when,
        [
            f"2026-11-01T23:00:00.000;1;abc;no;hci0;-14400;{NY}",
            f"2026-11-02T03:00:00.000;2;abc;no;hci0;32400;{TOKYO}",
        ],
    )
    assert nightqc.night_zone(ndir) == (None, "zone-changed")


def test_the_SAME_ZONE_TWICE_is_one_zone(tmp_path, monkeypatch):
    """Two starts in one night name one zone, which is the ordinary night. A restart is not a move."""
    monkeypatch.delenv("TEPNA_CAPTURE_TZ", raising=False)
    when = dt.datetime(2026, 11, 1, 23, 0, 0)
    ndir = _starts(
        str(tmp_path),
        when,
        [
            f"2026-11-01T23:00:00.000;1;abc;no;hci0;-14400;{NY}",
            f"2026-11-02T01:30:00.000;2;abc;no;hci0;-18000;{NY}",
        ],
    )
    assert nightqc.night_zone(ndir) == (ZoneInfo(NY), "stated")


def test_a_stated_zone_THIS_MACHINE_CANNOT_LOAD_refuses_by_its_own_name(tmp_path, monkeypatch):
    """The night stated a zone and this reader's tzdata is short. That is a fact about the machine, so
    it refuses under its own reason rather than substituting a zone the night never named.

    `capture_zone()` RAISES on the same shape, deliberately: that name is an operator's configuration,
    and a reader that believes it states the capture zone while reading its own is the loud case. A
    name read from a FILE is data, so one unreadable night must not stop every other night."""
    monkeypatch.delenv("TEPNA_CAPTURE_TZ", raising=False)
    when = dt.datetime(2026, 11, 1, 23, 0, 0)
    ndir = _starts(str(tmp_path), when, ["2026-11-01T23:00:00.000;1;abc;no;hci0;-14400;Mars/Olympus"])
    assert nightqc.night_zone(ndir) == (None, "zone-unloadable")


def test_a_TORN_ROW_names_no_zone_and_stops_nothing(tmp_path, monkeypatch):
    """A half-written row is skipped, as in every sidecar reader here. The night's other row answers."""
    monkeypatch.delenv("TEPNA_CAPTURE_TZ", raising=False)
    when = dt.datetime(2026, 11, 1, 23, 0, 0)
    ndir = _starts(
        str(tmp_path),
        when,
        ["2026-11-01T23:00:0", f"2026-11-02T01:30:00.000;2;abc;no;hci0;-18000;{NY}"],
    )
    assert nightqc.night_zone(ndir) == (ZoneInfo(NY), "stated")


# ── the two readers, one answer ───────────────────────────────────────────────


def _ppg_file(ndir: str, first_row_label: str) -> str:
    """A capture file whose FIRST host stamp carries the label under test, and a later row after it."""
    os.makedirs(ndir, exist_ok=True)
    path = os.path.join(ndir, "Polar_test_20261031_230000_PPG.txt")
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write("Phone timestamp;sensor timestamp [ns];channel 0\n")
        fh.write(f"{first_row_label};0;1\n")
        fh.write("2026-11-01T04:00:00.000;0;1\n")
    return path


def test_an_OFF_BOX_READER_resolves_the_FOLD_THE_BOX_WROTE_in_any_process_zone(tmp_path, monkeypatch):
    """🔴 THE ACCEPTANCE ITEM. A 01:30 label on 2026-11-01 named TWO instants in `America/New_York`,
    because US daylight time ended that morning.
    and the file cannot be spanned across that ambiguity (the choice is worth 3600 s). A reader in
    `UTC` and a reader in `Asia/Tokyo` must both say so, because the night stated the zone.

    The contrast is the point. With no stated zone the same file reads as unambiguous in `UTC`, which
    is the reader's own zone answering a question about the box."""
    monkeypatch.delenv("TEPNA_CAPTURE_TZ", raising=False)
    when = dt.datetime(2026, 10, 31, 23, 0, 0)
    ndir = _starts(str(tmp_path), when, [f"2026-10-31T23:00:00.000;1;abc;no;hci0;-14400;{NY}"])
    path = _ppg_file(ndir, "2026-11-01T01:30:00.000")
    before = os.environ.get("TZ")
    try:
        answers = []
        for reader in ("UTC", TOKYO):
            monkeypatch.setenv("TZ", reader)
            time.tzset()
            answers.append(nightqc.file_host_span_sec(path))
        assert answers == [None, None], f"the stated fold must refuse in every reader zone: {answers}"
        bare = _starts(str(tmp_path), dt.datetime(2026, 12, 1, 23, 0, 0), [])
        unstated = _ppg_file(bare, "2026-11-01T01:30:00.000")
        monkeypatch.setenv("TZ", "UTC")
        time.tzset()
        assert nightqc.file_host_span_sec(unstated) is not None
    finally:
        if before is None:
            monkeypatch.delenv("TZ", raising=False)
        else:
            monkeypatch.setenv("TZ", before)
        time.tzset()


def test_a_CALLER_THAT_HOLDS_THE_ZONE_passes_it_and_the_file_reader_takes_it(tmp_path, monkeypatch):
    """`scan_night` resolves the night once, so the sidecar is not re-read per file. A passed zone is
    used as given, which is what makes one read serve a whole night."""
    monkeypatch.delenv("TEPNA_CAPTURE_TZ", raising=False)
    when = dt.datetime(2026, 10, 31, 23, 0, 0)
    ndir = _starts(str(tmp_path), when, [])
    path = _ppg_file(ndir, "2026-11-01T01:30:00.000")
    assert nightqc.file_host_span_sec(path, zone=ZoneInfo(NY)) is None
    assert nightqc.file_host_span_sec(path, zone=ZoneInfo("UTC")) is not None


def test_an_UNDECIDABLE_ZONE_REFUSES_THE_SPAN_rather_than_resolving_it_in_the_READERS_OWN(tmp_path, monkeypatch):
    """🔴 A REFUSAL MUST REACH THE CONSUMER. `night_zone` refuses a night holding two zone names, and
    a `None` zone means "the reader's own" to `fold_candidates_ms`. So the refusal came back as a
    confident span — the answer the brief forbids, and worse than the `capture_zone()` this reader
    took before the night stated anything.

    Each leg proves the file CAN be spanned first, under a zone passed by hand. The `None` beside it
    is then the refusal and never a short file."""
    monkeypatch.delenv("TEPNA_CAPTURE_TZ", raising=False)
    changed = _starts(
        str(tmp_path),
        dt.datetime(2026, 10, 31, 23, 0, 0),
        [
            f"2026-10-31T23:00:00.000;1;abc;no;hci0;-14400;{NY}",
            f"2026-10-31T23:30:00.000;2;abc;no;hci0;32400;{TOKYO}",
        ],
    )
    unloadable = _starts(
        str(tmp_path),
        dt.datetime(2026, 12, 2, 23, 0, 0),
        ["2026-12-02T23:00:00.000;1;abc;no;hci0;-18000;Mars/Olympus"],
    )
    for ndir, reason in ((changed, "zone-changed"), (unloadable, "zone-unloadable")):
        assert nightqc.night_zone(ndir)[1] == reason
        path = _ppg_file(ndir, "2026-10-31T23:05:00.000")
        assert nightqc.file_host_span_sec(path, zone=ZoneInfo("UTC")) == 17700.0
        assert nightqc.file_host_span_sec(path) is None, f"{reason} must refuse the span"


def test_A_REASON_THE_CALLER_ALREADY_HOLDS_decides_without_a_second_sidecar_read(tmp_path, monkeypatch):
    """`scan_night` resolves the night once and hands both halves down. A refusal passed in refuses,
    and an ABSENCE passed in still answers: nothing names a zone there, so this reader behaves as it
    always has and its own `zone_stated` says so."""
    monkeypatch.delenv("TEPNA_CAPTURE_TZ", raising=False)
    ndir = _starts(str(tmp_path), dt.datetime(2026, 10, 31, 23, 0, 0), [])
    path = _ppg_file(ndir, "2026-10-31T23:05:00.000")
    assert nightqc.file_host_span_sec(path, zone_reason="zone-changed") is None
    # The number is the READER's own answer, because nothing named a zone. Row
    # `2026-12-02-localstamp-reads-the-fold-through-the-readers-zone` holds that gap, so this leg
    # pins only that an absence still answers, never which zone answered it.
    assert nightqc.file_host_span_sec(path, zone_reason="absent") is not None


def test_SCAN_NIGHT_carries_the_refusal_to_every_FILE_RECORD(tmp_path, monkeypatch):
    """One resolution per night, and the record reads `host_span_sec` None for a night whose own zone
    no reader can decide. A wired refusal is the point: `night_zone` refusing while `scan_night`
    answers would hide the refusal one layer down."""
    monkeypatch.delenv("TEPNA_CAPTURE_TZ", raising=False)
    ndir = _starts(
        str(tmp_path),
        dt.datetime(2026, 10, 31, 23, 0, 0),
        [
            f"2026-10-31T23:00:00.000;1;abc;no;hci0;-14400;{NY}",
            f"2026-10-31T23:30:00.000;2;abc;no;hci0;32400;{TOKYO}",
        ],
    )
    _ppg_file(ndir, "2026-10-31T23:05:00.000")
    spans = [r.get("host_span_sec") for r in nightqc.scan_night(ndir) if r["file"].endswith("_PPG.txt")]
    assert spans == [None], f"a refused zone must leave no span behind: {spans}"
