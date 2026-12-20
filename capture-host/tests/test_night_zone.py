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

import builtins
import datetime as dt
import os
import pathlib
import subprocess
import sys
import time

import nightqc
import writers
from zoneinfo import ZoneInfo

NY = "America/New_York"
TOKYO = "Asia/Tokyo"
UTC = "UTC"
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


# ── a date on which no daemon started ─────────────────────────────────────────


def _row(zone: str) -> str:
    return f"2026-12-17T16:03:00.000;1;abc;no;hci0;-18000;{zone}"


def _captures(tmp_path, monkeypatch, **nights: list[str] | None) -> str:
    """A captures folder: `d17=[rows]` is a night with a sidecar, `d18=None` a night without one."""
    monkeypatch.delenv("TEPNA_CAPTURE_TZ", raising=False)
    for key, rows in nights.items():
        when = dt.datetime(2026, 12, int(key[1:]), 21, 0, 0)
        if rows is None:
            os.makedirs(writers.night_dir(str(tmp_path), when), exist_ok=True)
        else:
            _starts(str(tmp_path), when, rows)
    return os.path.join(str(tmp_path), "captures")


def test_a_night_WITHOUT_A_START_takes_the_zone_of_the_daemon_that_was_RUNNING(tmp_path, monkeypatch):
    """2026-12-18: the daemon ran all day, so the folder got no `STARTS.csv` and the night no zone. The
    LAST start before it wrote the stamps, across a second day without one, and a LATER start did not."""
    root = _captures(
        tmp_path, monkeypatch, d15=[_row(UTC)], d17=[_row(UTC), _row(NY)], d18=None, d19=None, d20=[_row(TOKYO)]
    )
    for day in ("2026-12-18", "2026-12-19"):
        zone, why = nightqc.night_zone(os.path.join(root, day))
        assert (str(zone), why) == (NY, "carried")
    # a trailing separator and a relative path name the same folder
    monkeypatch.chdir(root)
    for spelled in ("2026-12-18", "2026-12-18/", os.path.join(root, "2026-12-18", "")):
        assert nightqc.night_zone(spelled)[1] == "carried"


def test_a_CARRIED_zone_beats_the_configured_one_and_a_stated_one_beats_both(tmp_path, monkeypatch):
    root = _captures(tmp_path, monkeypatch, d17=[_row(NY)], d18=None, d19=[_row(TOKYO)])
    monkeypatch.setenv("TEPNA_CAPTURE_TZ", UTC)
    assert [(str(z), w) for z, w in (nightqc.night_zone(os.path.join(root, f"2026-12-{d}")) for d in (18, 19))] == [
        (NY, "carried"),
        (TOKYO, "stated"),
    ]


def test_the_LAST_start_answers_alone_and_an_OLDER_name_never_stands_in(tmp_path, monkeypatch):
    """∅ The running daemon named no zone, so the night has none. An earlier daemon is not a witness."""
    root = _captures(tmp_path, monkeypatch, d16=[_row(NY)], d17=[_row(NY), _row(" ")], d18=None)
    assert nightqc.night_zone(os.path.join(root, "2026-12-18")) == (None, "no-sidecar")
    old = "2026-12-17T16:03:00.000;1;abc;no;hci0"
    _starts(str(tmp_path), dt.datetime(2026, 12, 17, 21), [_row(NY), old])
    assert nightqc.night_zone(os.path.join(root, "2026-12-18")) == (None, "no-sidecar")


def test_a_sidecar_with_a_HEADER_ALONE_is_no_start_and_the_search_goes_on(tmp_path, monkeypatch):
    root = _captures(tmp_path, monkeypatch, d16=[_row(NY)], d17=[], d18=None)
    zone, why = nightqc.night_zone(os.path.join(root, "2026-12-18"))
    assert (str(zone), why) == (NY, "carried")


def test_only_a_DATE_FOLDER_THAT_EXISTS_takes_a_carried_zone(tmp_path, monkeypatch):
    """No folder means that the box wrote nothing that day. A folder that is not a date has no order."""
    root = _captures(tmp_path, monkeypatch, d17=[_row(NY)])
    for name in ("2026-12-18", "cpap", "2026-12-18-copy"):
        assert nightqc.night_zone(os.path.join(root, name)) == (None, "no-sidecar")
    for name in ("cpap", "2026-12-18-copy"):
        os.makedirs(os.path.join(root, name))
        assert nightqc.night_zone(os.path.join(root, name)) == (None, "no-sidecar")
    # and a neighbour that is not a date never answers for one that is
    _starts(str(tmp_path), dt.datetime(2026, 12, 17, 21), [])
    os.makedirs(os.path.join(root, "2026-12-18"))
    with open(os.path.join(root, "2026-12-18-copy", writers.STARTS_NAME), "w", encoding="utf-8") as fh:
        fh.write(writers._STARTS_HEADER + _row(NY) + "\n")
    assert nightqc.night_zone(os.path.join(root, "2026-12-18")) == (None, "no-sidecar")


def test_the_carried_name_comes_from_an_EARLIER_folder_never_from_the_night_itself(tmp_path, monkeypatch):
    """The daemon that was running when the folder opened started on an earlier date. A start inside the
    night is the night's own statement, and `night_zone` reads that one first."""
    root = _captures(tmp_path, monkeypatch, d17=[_row(NY)], d18=[_row(TOKYO)])
    night = os.path.join(root, "2026-12-18")
    assert nightqc._carried_zone_name(night) == NY
    assert nightqc.night_zone(night) == (ZoneInfo(TOKYO), "stated")


def test_a_CARRIED_name_this_machine_cannot_load_refuses_as_a_stated_one_does(tmp_path, monkeypatch):
    root = _captures(tmp_path, monkeypatch, d17=[_row("Mars/Olympus")], d18=None)
    assert nightqc.night_zone(os.path.join(root, "2026-12-18")) == (None, "zone-unloadable")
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


def _ppg_file(ndir: str, first_row_label: str, name: str = "Polar_test_20261031_230000_PPG.txt") -> str:
    """A capture file whose FIRST host stamp carries the label under test, and a later row after it."""
    os.makedirs(ndir, exist_ok=True)
    path = os.path.join(ndir, name)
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


# ── the symlink parse, one assertion per decision it makes ────────────────────


def test_the_FIRST_zoneinfo_mark_names_the_ROOT_so_a_repeated_word_stays_in_the_name(tmp_path):
    """The mark is the zoneinfo ROOT, and a root is the FIRST `/zoneinfo/` in the target. A zone
    directory that repeats the word therefore keeps it: the name is everything below the root, and
    taking the last mark instead would silently drop a path element from the name."""
    link = tmp_path / "localtime"
    link.symlink_to(f"{ZONEINFO}/zoneinfo/Zed")
    assert writers.host_zone_name(str(link), str(tmp_path / "no-file")) == "zoneinfo/Zed"


def test_a_target_that_IS_a_zoneinfo_path_from_the_ROOT_still_names_its_zone(tmp_path):
    """An image may link straight at `/zoneinfo/<Zone>`, so the mark sits at offset 0. The test is
    whether the mark was FOUND, never whether it sits after something, and a bound that demands a
    character in front of it loses that whole class of box to the `None` arm."""
    link = tmp_path / "localtime"
    link.symlink_to("/zoneinfo/Europe/Prague")
    assert writers.host_zone_name(str(link), str(tmp_path / "no-file")) == "Europe/Prague"


def test_the_name_STRIP_removes_SEPARATORS_only_never_a_character_of_the_name(tmp_path):
    """A target may carry a trailing slash, and the name must survive it whole. The strip takes the
    separator and nothing else, so a one-character zone directory still names a zone. A strip that
    ate name characters would hand back `""` and fall through to the file as if the link said
    nothing."""
    trailing = tmp_path / "trailing"
    trailing.symlink_to(f"{ZONEINFO}/{NY}/")
    assert writers.host_zone_name(str(trailing), str(tmp_path / "no-file")) == NY
    short = tmp_path / "short"
    short.symlink_to(f"{ZONEINFO}/X/")
    assert writers.host_zone_name(str(short), str(tmp_path / "no-file")) == "X"


# ── the zone reaches the file reader, once per night ──────────────────────────


def test_SCAN_NIGHT_HANDS_THE_ZONE_DOWN_so_a_stated_fold_refuses_in_every_reader_zone(tmp_path, monkeypatch):
    """🔴 The record is where a consumer reads the span, so the zone must reach THAT call. The night
    states `America/New_York` and its file opens on the 01:30 label that zone folded, so the record
    refuses. A reader in `UTC` sees the same label as one instant, which is why a scan that passed no
    zone would publish a confident span for a question the box alone can answer."""
    monkeypatch.delenv("TEPNA_CAPTURE_TZ", raising=False)
    ndir = _starts(
        str(tmp_path),
        dt.datetime(2026, 10, 31, 23, 0, 0),
        [f"2026-10-31T23:00:00.000;1;abc;no;hci0;-14400;{NY}"],
    )
    path = _ppg_file(ndir, "2026-11-01T01:30:00.000")
    before = os.environ.get("TZ")
    try:
        monkeypatch.setenv("TZ", "UTC")
        time.tzset()
        # The contrast first: in the reader's own zone this very file spans, so the `None` below is
        # the stated fold refusing and never a short or unreadable file.
        assert nightqc.file_host_span_sec(path, zone=ZoneInfo("UTC")) is not None
        spans = [r.get("host_span_sec") for r in nightqc.scan_night(ndir) if r["file"].endswith("_PPG.txt")]
        assert spans == [None], f"the night's own zone must decide the record's span: {spans}"
    finally:
        if before is None:
            monkeypatch.delenv("TZ", raising=False)
        else:
            monkeypatch.setenv("TZ", before)
        time.tzset()


def test_SCAN_NIGHT_resolves_the_zone_ONCE_and_the_file_reader_never_reads_the_sidecar_again(tmp_path, monkeypatch):
    """One sidecar read serves the whole night, and the REASON travels beside the zone. A refused
    night is what shows it: the zone is `None` there, so a call that dropped the reason would send
    the file reader back to the sidecar once per file. The answer is the same `None` either way, so
    only the CALL LIST sees the difference."""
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
    _ppg_file(ndir, "2026-10-31T23:40:00.000", name="Polar_test_20261031_234000_PPG.txt")
    seen = []
    real = nightqc.night_zone

    def counted(night_dir):
        seen.append(night_dir)
        return real(night_dir)

    monkeypatch.setattr(nightqc, "night_zone", counted)
    spans = [r.get("host_span_sec") for r in nightqc.scan_night(ndir) if r["file"].endswith("_PPG.txt")]
    assert spans == [None, None], f"a refused zone leaves no span on any file: {spans}"
    assert seen == [ndir], f"one resolution per night, never one per file: {seen}"


def test_both_zone_READERS_name_their_encoding_under_warn_default_encoding(tmp_path):
    """A text `open` with no named encoding takes the locale's, so the same file reads differently on
    two boxes. Both zone readers open one: `/etc/timezone` and the night's own sidecar. A subprocess
    is the only way to ask, because `-X warn_default_encoding` is a startup flag."""
    zfile = tmp_path / "timezone"
    zfile.write_text(f"{TOKYO}\n", encoding="utf-8")
    ndir = _starts(
        str(tmp_path),
        dt.datetime(2026, 10, 31, 23, 0, 0),
        [f"2026-10-31T23:00:00.000;1;abc;no;hci0;-14400;{NY}"],
    )
    script = (
        "import nightqc, writers\n"
        f"assert writers.host_zone_name({str(tmp_path / 'no-link')!r}, {str(zfile)!r}) == {TOKYO!r}\n"
        f"assert nightqc.night_zone({ndir!r})[1] == 'stated'\n"
    )
    env = dict(os.environ, PYTHONPATH=str(pathlib.Path(writers.__file__).parent))
    r = subprocess.run(
        [sys.executable, "-X", "warn_default_encoding", "-W", "error::EncodingWarning", "-c", script],
        capture_output=True,
        text=True,
        env=env,
    )
    # The witness first: an unrelated failure also exits non-zero, and that is not an encoding defect.
    assert "EncodingWarning" not in r.stderr, "a zone reader's open() must name an encoding:\n" + r.stderr[-800:]
    assert r.returncode == 0, "the probe itself failed, which says nothing about encoding:\n" + r.stderr[-800:]


def test_both_zone_READERS_name_utf8_IN_THE_CALL_so_nothing_can_drop_it(tmp_path, monkeypatch):
    """The probe above runs a CHILD, and a change to this process is invisible to it. So this test
    reads the call itself: both zone readers name `utf-8` to `open`, and neither leaves the codec to
    the locale. A locale monkeypatch cannot stand in — CPython resolves the default encoding in C,
    below the `locale` module, so `open(path)` reads UTF-8 here whatever this process says."""
    unnamed = object()
    zfile = tmp_path / "timezone"
    zfile.write_text(f"{TOKYO}\n", encoding="utf-8")
    ndir = _starts(
        str(tmp_path),
        dt.datetime(2026, 10, 31, 23, 0, 0),
        [f"2026-10-31T23:00:00.000;1;abc;no;hci0;-14400;{NY}"],
    )
    starts = os.path.join(ndir, writers.STARTS_NAME)
    real = builtins.open
    seen: list[tuple[str, object]] = []

    def spy(file, *args, **kwargs):
        seen.append((str(file), kwargs.get("encoding", unnamed)))
        return real(file, *args, **kwargs)

    monkeypatch.setattr(builtins, "open", spy)
    assert writers.host_zone_name(str(tmp_path / "no-link"), str(zfile)) == TOKYO
    assert nightqc.night_zone(ndir)[1] == "stated"
    named = {path: enc for path, enc in seen if path in (str(zfile), starts)}
    assert named == {str(zfile): "utf-8", starts: "utf-8"}, f"a zone reader left the codec open: {named}"


# ── the arrival sidecar reads in the night's zone too ──────────────────────────
_ARRIVAL_DELAY_MS = 200.0


def _arrival_csv(ndir: str, rows: list[tuple[str, int]]) -> str:
    """A `*_PMDARRIVAL.csv` sidecar: one host stamp and one device counter per packet."""
    os.makedirs(ndir, exist_ok=True)
    path = os.path.join(ndir, "Polar_test_20261031_230000_PMDARRIVAL.csv")
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write("Phone timestamp;device;meas;first_sensor_ns;last_sensor_ns;n_samples\n")
        for stamp, dev_ns in rows:
            fh.write("%s;H10;ecg;%d;%d;73\n" % (stamp, dev_ns, dev_ns))
    return path


def _arrival_rows(n: int = 120) -> list[tuple[str, int]]:
    """Two minutes of packets from 2026-11-01 00:30 in `America/New_York`.

    The label is unambiguous in that zone, so these rows ask one question only: which zone READS
    them. A reader in `UTC` takes the same text four hours early, and every offset it publishes
    moves by that much. The device counter is derived from the true instant, so the planted
    host-minus-device offset is `_ARRIVAL_DELAY_MS` on every row.
    """
    z = ZoneInfo(NY)
    t0 = dt.datetime(2026, 11, 1, 0, 30, 0, tzinfo=z)
    out = []
    for i in range(n):
        inst = t0 + dt.timedelta(seconds=i)
        dev_ms = inst.timestamp() * 1000.0 - _ARRIVAL_DELAY_MS - nightqc._POLAR_EPOCH_MS
        out.append((inst.replace(tzinfo=None).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3], int(dev_ms * 1e6)))
    return out


def test_ARRIVAL_QUALITY_resolves_every_stamp_in_the_NIGHTS_zone_and_never_the_READERS(tmp_path, monkeypatch):
    """🔴 The offset a consumer spends is `host − device`, so whatever reads the host stamp sets it.
    The night states `America/New_York`, and a reader in `UTC` must publish the box's own 200 ms.

    FOUR NIGHTS, ONE PER ROAD, in the order `arrival_quality` tries them.
      · `stated` records an offset and a zone.
      · `silent` records the offset and NO zone. LS-1 made that road arithmetic, so the writer's own
        `-14400` converts every stamp and this reader publishes the same 200 ms with no zone to read.
        Before LS-1 this night was the witness, and it drifted.
      · `zoned` records the ZONE and no offset, so the night's own zone is the only road left. It
        is the one night where the zone argument decides the answer, and dropping it reads the rows
        four hours early in this reader.
      · `mute` records NEITHER, nothing configures one, and the same rows then read four hours early —
        which is the size of the error the two statements remove.
    """
    monkeypatch.delenv("TEPNA_CAPTURE_TZ", raising=False)
    rows = _arrival_rows()
    when = dt.datetime(2026, 10, 31, 23, 0, 0)
    stated = _starts(str(tmp_path / "stated"), when, ["2026-10-31T23:00:00.000;1;abc;no;hci0;-14400;" + NY])
    silent = _starts(str(tmp_path / "silent"), when, ["2026-10-31T23:00:00.000;1;abc;no;hci0;-14400;"])
    mute = _starts(str(tmp_path / "mute"), when, ["2026-10-31T23:00:00.000;1;abc;no;hci0;;"])
    zoned = _starts(str(tmp_path / "zoned"), when, ["2026-10-31T23:00:00.000;1;abc;no;hci0;;" + NY])
    for _nd in (stated, silent, mute, zoned):
        _arrival_csv(_nd, rows)
    before = os.environ.get("TZ")
    try:
        monkeypatch.setenv("TZ", "UTC")
        time.tzset()
        assert nightqc.night_zone(stated) == (ZoneInfo(NY), "stated")
        assert nightqc.night_zone(silent) == (None, "absent")
        assert nightqc.night_zone(mute) == (None, "absent")
        assert nightqc.recorded_writer_offset(mute) is None
        # CONTROL · this night states the zone and records NO offset, so only the zone can convert
        assert nightqc.night_zone(zoned) == (ZoneInfo(NY), "stated")
        assert nightqc.recorded_writer_offset(zoned) is None
        got = nightqc.arrival_quality(stated)[0]["offset"]
        recorded = nightqc.arrival_quality(silent)[0]["offset"]
        bare = nightqc.arrival_quality(mute)[0]["offset"]
        by_zone = nightqc.arrival_quality(zoned)[0]["offset"]
    finally:
        if before is None:
            monkeypatch.delenv("TZ", raising=False)
        else:
            monkeypatch.setenv("TZ", before)
        time.tzset()
    assert abs(got["offset_ms"] - _ARRIVAL_DELAY_MS) < 50.0, got
    # The RECORDED road answers without a zone, which is the whole of LS-1 at this call site.
    assert abs(recorded["offset_ms"] - _ARRIVAL_DELAY_MS) < 50.0, recorded
    adrift = bare.get("offset_ms")
    assert adrift is None or abs(adrift - _ARRIVAL_DELAY_MS) > 1000.0, bare
    # 🔴 THE ZONE ROAD, AND THE ONLY ONE THAT READS THE ZONE ARGUMENT. `mute` above is the same
    # night with the statement removed, so the pair measures what the argument is worth: 200 ms
    # against four hours.
    assert abs(by_zone["offset_ms"] - _ARRIVAL_DELAY_MS) < 50.0, by_zone


# ── TZR-1: the three readers that still resolved in the READER's zone ─────────
#
# Row `2026-12-05-three-fold-readers-still-resolve-in-the-readers-zone`. TZ-1 bound
# `file_host_span_sec` and `scan_night`; these three kept the old road. Each one now takes the
# night's stated zone, and each one REFUSES under the night's own reason rather than walking a
# fall-back seam in whatever zone the reader happens to run in.


def _two_zone_night(root: str, when: dt.datetime) -> str:
    """A night whose STARTS names TWO zones, which `night_zone` refuses as `zone-changed`."""
    return _starts(
        root,
        when,
        [
            "2026-10-31T23:00:00.000;1;abc;no;hci0;-14400;" + NY,
            "2026-11-01T02:00:00.000;2;abc;no;hci0;-18000;" + TOKYO,
        ],
    )


def test_NIGHT_FLOOR_refuses_a_night_whose_own_zone_no_reader_can_decide(tmp_path, monkeypatch):
    """🔴 The jitter estimators read DELTAS, so an unresolved fall-back seam reaches every one of
    them: the seam is a one-hour step inside the series, not an offset that cancels.

    Asserted on the CALL LIST as well as the answer. A refusal that still parsed every sidecar would
    return the same shape while resolving 120 host stamps in the reader's own zone, and the floor is
    a MINIMUM, so nothing downstream reds when it reads one hour too low."""
    monkeypatch.delenv("TEPNA_CAPTURE_TZ", raising=False)
    import jitterfloor

    when = dt.datetime(2026, 10, 31, 23, 0, 0)
    ndir = _two_zone_night(str(tmp_path / "changed"), when)
    _arrival_csv(ndir, _arrival_rows())
    seen: list = []
    real = jitterfloor.parse_pmdarrival

    def spy(path, *, offset_sec=None, zone=None):
        seen.append(zone)
        return real(path, offset_sec=offset_sec, zone=zone)

    monkeypatch.setattr(jitterfloor, "parse_pmdarrival", spy)
    got = jitterfloor.night_floor(pathlib.Path(ndir))
    assert got == {"streams": {}, "floor": None, "zone_reason": "zone-changed"}
    assert seen == [], "a refused night must parse no sidecar at all"
    # ANTI-VACUITY: the same rows under a STATED zone answer, and the zone reaches every sidecar.
    stated = _starts(str(tmp_path / "stated"), when, ["2026-10-31T23:00:00.000;1;abc;no;hci0;;" + NY])
    _arrival_csv(stated, _arrival_rows())
    seen.clear()
    ok = jitterfloor.night_floor(pathlib.Path(stated))
    assert seen == [ZoneInfo(NY)], seen
    assert ok["zone_reason"] == "stated" and ok["streams"], ok


def test_ARRIVAL_QUALITY_publishes_no_HOST_AXIS_number_over_a_refused_zone(tmp_path, monkeypatch):
    """🔴 §∅ — an output over absent input reports the absence. Every field this nulls reads
    `arrival − device`, and the device counter is the only half that needs no zone.

    The refusal is NAMED for whose zone refused (`night-zone-changed`), never the borrowed
    `zone-changed`: a consumer reading `offset.reason` must learn that the NIGHT was undecidable and
    not guess that this reader's own clock was."""
    monkeypatch.delenv("TEPNA_CAPTURE_TZ", raising=False)
    when = dt.datetime(2026, 10, 31, 23, 0, 0)
    ndir = _two_zone_night(str(tmp_path / "changed"), when)
    _arrival_csv(ndir, _arrival_rows())
    calls: list = []
    monkeypatch.setattr(nightqc, "transport_share", lambda *a, **k: calls.append(a) or None)
    rec = nightqc.arrival_quality(ndir)[0]
    assert rec["offset"] == {"ok": False, "reason": "night-zone-changed", "n": rec["rows"]}
    for field in nightqc._ZONE_REFUSED_HOST_FIELDS:
        assert rec[field] is None, f"{field} reads the host axis, so a refused zone has none of it"
    assert calls == [], "the transport pass writes over the nulls, so a refused night skips it"
    # THE DEVICE COUNTER NEEDS NO ZONE, so these three survive the refusal and still describe it.
    assert rec["rows"] == 120 and rec["device"] == "H10" and rec["meas"] == "ecg"
    assert rec["quantised"] is not None and rec["device_epoch"] is not None


def test_RTC_SPAN_refuses_under_the_NIGHTS_own_reason_and_the_SUMMARY_carries_it(tmp_path, monkeypatch):
    """🔴 A WIRED refusal is the point. `_rtc_span_h` refusing while `rtc_drift_summary` answered
    would hide the refusal one layer down, exactly as row
    `2026-12-05-three-fold-readers-still-resolve-in-the-readers-zone` describes.

    `reads`, both offsets and `drift_s` are untouched: a difference of two offsets needs no fold."""
    monkeypatch.delenv("TEPNA_CAPTURE_TZ", raising=False)
    assert nightqc._rtc_span_h(["2026-10-31T23:00:00.000"], zone_reason="zone-unloadable") == (
        None,
        "night-zone-unloadable",
    )
    when = dt.datetime(2026, 10, 31, 23, 0, 0)
    ndir = _two_zone_night(str(tmp_path / "changed"), when)
    rtc = os.path.join(ndir, "Polar_test_20261031_230000_RTCLOG.csv")
    with open(rtc, "w", encoding="utf-8", newline="\n") as fh:
        fh.write("Phone timestamp;event;rtc_offset_s;a;b;c;d\n")
        fh.write("2026-10-31T23:00:00.000;read;1.0;;;;\n")
        fh.write("2026-11-01T05:20:00.000;read;3.4;;;;\n")
    got = nightqc.rtc_drift_summary(rtc)
    assert got["span_h"] is None and got["span_h_reason"] == "night-zone-changed"
    assert got["reads"] == 2 and got["drift_s"] == 2.4 and got["drift_s_reason"] is None


# ── THE SAME THREE READERS, ON THE ROAD THAT ANSWERS ──────────────────────────
# Row `2026-12-05-three-fold-readers-still-resolve-in-the-readers-zone`, second half. The tests above
# assert each reader REFUSES an undecidable night, and a reader that simply DROPPED the zone would
# refuse that night too. So the refusal tests leave the stated road unmeasured. These three bind it:
# the zone the night states is the zone the fold is read in, and the deployment's own zone answers a
# different number for the same text.

_SEAM_MINUTES = (0, 31, 71, 151)


def _seam_series() -> tuple[list[str], list[int]]:
    """Four stamps across the 2026-11-01 fall-back hour of `America/New_York`, with device counters.

    The instants are 0, 31, 71 and 151 minutes after 04:59 UTC, so the third lands in the REPEATED
    hour and wears an `01:xx` label an earlier instant already wore. A reader in a zone without that
    seam takes the labels as written and puts the third stamp BEFORE the second.

    The counters are derived from the true instants, so `host − device` is `_ARRIVAL_DELAY_MS` on
    every row and the resolver's device rule can decide the fold — between the two candidates the
    night's own zone offers, and nothing else offers.
    """
    z = ZoneInfo(NY)
    t0 = dt.datetime(2026, 11, 1, 4, 59, 0, tzinfo=dt.timezone.utc)
    stamps: list[str] = []
    counters: list[int] = []
    for m in _SEAM_MINUTES:
        inst = t0 + dt.timedelta(minutes=m)
        stamps.append(inst.astimezone(z).replace(tzinfo=None).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3])
        dev_ms = inst.timestamp() * 1000.0 - _ARRIVAL_DELAY_MS - nightqc._POLAR_EPOCH_MS
        counters.append(int(dev_ms * 1e6))
    return stamps, counters


def _clock_plus_noise(n: int = 900, noise: float = 0.5, seed: int = 1):
    """One shared random-walk clock seen by two streams, each with independent arrival noise."""
    import random

    r = random.Random(seed)
    clk: list[float] = []
    v = 0.0
    for _ in range(n):
        v += r.gauss(0, 1.0)
        clk.append(v)
    return ([c + r.gauss(0, noise) for c in clk], [c + r.gauss(0, noise) for c in clk])


def _two_arrival_streams(ndir: str, phases_a, phases_b, meas_a="ecg", meas_b="acc", dev="H10") -> str:
    """A `*_PMDARRIVAL.csv` carrying TWO streams of one device on a 1 s cadence, well clear of any
    seam: this fixture asks whether the transport pass RAN, never how it folded."""
    os.makedirs(ndir, exist_ok=True)
    path = os.path.join(ndir, "Polar_test_20261031_230000_PMDARRIVAL.csv")
    z = ZoneInfo(NY)
    t0 = dt.datetime(2026, 11, 1, 3, 0, 0, tzinfo=dt.timezone.utc)
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write("Phone timestamp;device;meas;first_sensor_ns;last_sensor_ns;n_samples\n")
        for meas, phases in ((meas_a, phases_a), (meas_b, phases_b)):
            for i, ph in enumerate(phases):
                tick = t0 + dt.timedelta(seconds=i)
                arrival = tick + dt.timedelta(milliseconds=ph)
                dev_ns = int((tick.timestamp() * 1000.0 - nightqc._POLAR_EPOCH_MS) * 1e6)
                stamp = arrival.astimezone(z).replace(tzinfo=None).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3]
                fh.write("%s;%s;%s;%d;%d;73\n" % (stamp, dev, meas, dev_ns, dev_ns))
    return path


def test_the_RTC_SPAN_walks_the_NIGHTS_fold_and_never_the_DEPLOYMENTS(tmp_path, monkeypatch):
    """🔴 The night states `America/New_York`, the deployment names `Asia/Tokyo`, and only the
    night's own zone holds the 2026-11-01 fall-back hour.

    A span read without that seam is one whole hour of a night short, and it reds nothing: 1.5 h is
    an ordinary number for a readback series. The control below is the mutant's own answer, so this
    test states what it distinguishes rather than hoping."""
    monkeypatch.setenv("TEPNA_CAPTURE_TZ", TOKYO)
    stamps, _ = _seam_series()
    assert stamps[1][11:16] == "01:30" and stamps[2][11:16] == "01:10", stamps
    assert nightqc._rtc_span_h(stamps, zone=ZoneInfo(NY), zone_reason="stated") == (2.5, None)
    # CONTROL: the number FOLLOWS the zone, so a reader that borrows the deployment's answers 1.5.
    assert nightqc._rtc_span_h(stamps, zone=ZoneInfo(TOKYO), zone_reason="stated") == (1.5, None)
    assert nightqc._rtc_span_h(stamps, zone_reason="stated") == (1.5, None)
    # WIRED: the summary reads the zone off the night and hands it down to the walk.
    when = dt.datetime(2026, 10, 31, 23, 0, 0)
    ndir = _starts(str(tmp_path / "stated"), when, ["2026-10-31T23:00:00.000;1;abc;no;hci0;;" + NY])
    rtc = os.path.join(ndir, "Polar_test_20261031_230000_RTCLOG.csv")
    with open(rtc, "w", encoding="utf-8", newline="\n") as fh:
        fh.write("Phone timestamp;event;rtc_offset_s;a;b;c;d\n")
        for i, s in enumerate(stamps):
            fh.write("%s;read;%0.1f;;;;\n" % (s, 1.0 + i))
    got = nightqc.rtc_drift_summary(rtc)
    assert got["span_h"] == 2.5 and got["span_h_reason"] is None, got
    assert got["reads"] == 4 and got["drift_s"] == 3.0, got


def test_the_ARRIVAL_SIDECAR_READER_resolves_the_seam_in_the_NIGHTS_zone(tmp_path, monkeypatch):
    """🔴 `parse_pmdarrival` is the jitter floor's only reader of host stamps, and the floor is a
    MINIMUM over deltas. A seam read in the wrong zone shortens one delta by an hour and lengthens
    none, so nothing downstream reds — the floor simply reads lower than the link really is.

    The device counter decides this fold, which is the resolver's strongest rule. It decides between
    TWO CANDIDATES, and only the night's stated zone offers two."""
    monkeypatch.setenv("TEPNA_CAPTURE_TZ", TOKYO)
    import jitterfloor

    stamps, counters = _seam_series()
    path = _arrival_csv(str(tmp_path / "night"), list(zip(stamps, counters)))
    host = [h for h, _ in jitterfloor.parse_pmdarrival(pathlib.Path(path), zone=ZoneInfo(NY))["H10|ecg"]]
    assert host[2] - host[0] == 71 * 60_000.0, host
    assert host[3] - host[0] == 151 * 60_000.0, host
    # CONTROL: the same text with no zone stated reads the deployment's, which has no seam at all.
    bare = [h for h, _ in jitterfloor.parse_pmdarrival(pathlib.Path(path))["H10|ecg"]]
    assert bare[2] - bare[0] == 11 * 60_000.0, bare
    assert bare[3] - bare[0] == 91 * 60_000.0, bare


def test_the_TRANSPORT_PASS_skips_a_REFUSED_night_even_with_TWO_dense_streams(tmp_path, monkeypatch):
    """🔴 The transport pass writes OVER the nulls a refused zone left, so its skip needs a night
    that would otherwise publish a number. One stream never pairs, and the refusal test above has
    one — so this fixture carries two dense streams of one device.

    Every transport field reads `arrival − device`, and the arrival half needs the fold."""
    monkeypatch.delenv("TEPNA_CAPTURE_TZ", raising=False)
    when = dt.datetime(2026, 10, 31, 23, 0, 0)
    a, b = _clock_plus_noise()
    ndir = _two_zone_night(str(tmp_path / "changed"), when)
    _two_arrival_streams(ndir, a, b)
    rows = nightqc.arrival_quality(ndir)
    assert len(rows) == 2, rows
    assert all(r["transport"] is None for r in rows), [r["transport"] for r in rows]
    assert all(r["offset"]["reason"] == "night-zone-changed" for r in rows), rows
    # CONTROL: the same two streams under a STATED zone DO publish the shared clock.
    stated = _starts(str(tmp_path / "stated"), when, ["2026-10-31T23:00:00.000;1;abc;no;hci0;;" + NY])
    _two_arrival_streams(stated, a, b)
    ok = nightqc.arrival_quality(stated)
    assert len(ok) == 2, ok
    assert all(r["transport"] is not None for r in ok), [r["transport"] for r in ok]
