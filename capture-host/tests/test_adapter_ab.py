# tepna-capture — tests/test_adapter_ab.py
# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""Comparing two BLE adapters on the same sensors.

Three dongles sit on the box and "which receives better" is measurable — but only if each night can
say which radio produced it. Until 2026-07-26 none could, so the tests weigh heaviest on the refusal
to compare a night that cannot name its adapter: the whole experiment is "which radio", making a
remembered label the one input that must never be trusted.
"""

import datetime as dt
import pathlib

import pytest

import adapter_ab
import timeline


def _ts(h, m, s=0):
    return dt.datetime(2026, 7, 25, h, m, s).timestamp()


def _link(tmp_path, name, rows, stamp=None):
    d = tmp_path / name
    d.mkdir()
    hdr = "Phone timestamp;device;connected;rssi_dbm;battery_pct;frames_dropped;frames_duplicated;link_epoch;address\n"
    body = "".join(rows)
    (d / f"Tepna_{name.replace('-', '')}000000_LINK.csv").write_text((f"# {stamp}\n" if stamp else "") + hdr + body)
    return str(d)


def _row(t, conn, rssi, addr="AA", epoch=1):
    return f"{t:%Y-%m-%dT%H:%M:%S.000};H10;{conn};{rssi};80;;;{epoch};{addr}\n"


DEV = [{"name": "H10", "device_id": "02849638", "address": "AA", "streams": []}]


# ── the refusal ───────────────────────────────────────────────────────────────────────────────
def test_a_night_with_no_adapter_stamp_is_unattributable(tmp_path):
    """THE guard. An unstamped night cannot enter the comparison, and the operator must not be
    invited to supply the label from memory."""
    p = adapter_ab.night_profile(_link(tmp_path, "2026-07-25", [_row(dt.datetime(2026, 7, 25, 22, 0), 1, -60)]), DEV)
    assert p["adapter"] is None
    assert adapter_ab.unattributable(p) == ["2026-07-25"]


def test_a_stamped_night_is_attributable(tmp_path):
    p = adapter_ab.night_profile(
        _link(
            tmp_path,
            "2026-07-26",
            [_row(dt.datetime(2026, 7, 26, 22, 0), 1, -60)],
            stamp="adapter=AA:BB:CC:DD:E0:42 hci=hci2",
        ),
        DEV,
    )
    assert p["adapter"] == ["adapter=AA:BB:CC:DD:E0:42 hci=hci2"]
    assert adapter_ab.unattributable(p) == []


def test_the_stamp_does_not_break_the_column_header(tmp_path):
    """A comment line above the columns must not shift the parse — every existing reader takes the
    first line as the header."""
    d = _link(
        tmp_path,
        "2026-07-27",
        [_row(dt.datetime(2026, 7, 27, 22, 0), 1, -55)],
        stamp="adapter=AA:BB:CC:DD:E0:1F hci=hci0",
    )
    got = timeline.read_link_samples(d)
    assert list(got) == ["AA"], f"header mis-parsed with a comment present: {list(got)}"
    assert got["AA"][0][2] == -55.0


# ── the statistics that decide the verdict ────────────────────────────────────────────────────
def test_profile_reports_the_troughs_not_just_the_median(tmp_path):
    """A link is characterised by its bad moments. Two radios can share a median and differ entirely
    in how deep the troughs go, and it is the troughs that drop packets."""
    base = dt.datetime(2026, 7, 26, 22, 0)
    rows = [_row(base + dt.timedelta(seconds=30 * i), 1, r) for i, r in enumerate([-60] * 9 + [-95])]
    p = adapter_ab.night_profile(_link(tmp_path, "2026-07-26", rows, stamp="adapter=X hci=hci0"), DEV)
    h = p["devices"]["H10"]
    assert h["rssi_median"] == -60
    assert h["rssi_worst"] == -95, "the worst sample must survive into the report"
    assert h["frac_below_85"] == 0.1


T0 = dt.datetime(2026, 7, 26, 22, 0)


def _reconnects_of(tmp_path, *files):
    """(reconnects per hour, note) of a one-hour night. A file is [(minute, connected, epoch)]."""
    d = tmp_path / "2026-07-26"
    d.mkdir()
    for i, rows in enumerate(files):
        one = tmp_path / f"part{i}"
        one.mkdir()
        body = [_row(T0 + dt.timedelta(minutes=m), c, -70, epoch=e) for m, c, e in rows]
        src = _link(one, "2026-07-26", body, stamp="adapter=X hci=hci0")
        (d / f"Tepna_2026072622000{i}_LINK.csv").write_text(next(iter(pathlib.Path(src).iterdir())).read_text())
    h = adapter_ab.night_profile(str(d), DEV)["devices"]["H10"]
    return h["reconnects_per_h"], h["reconnects_note"]


def test_a_reconnect_that_no_row_shows_is_counted_from_the_counter(tmp_path):
    """The poller wrote no row in a radio recovery: `connected` reads 1 throughout, and the edges read 0."""
    assert _reconnects_of(tmp_path, [(0, 1, 3), (20, 1, 4), (40, 1, 6), (60, 1, 6)]) == (3.0, None)


def test_a_restart_of_the_counter_is_no_reconnect_and_ends_no_count(tmp_path):
    first = [(0, 1, 7), (20, 1, 8)]
    second = [(30, 1, 1), (60, 1, 2)]
    assert _reconnects_of(tmp_path, first, second) == (2.0, None)


def test_a_reconnect_between_two_files_of_one_daemon_is_counted(tmp_path):
    assert _reconnects_of(tmp_path, [(0, 1, 7), (20, 1, 7)], [(30, 1, 8), (60, 1, 8)]) == (1.0, None)


def test_a_blank_counter_is_unknown_and_not_a_zero(tmp_path):
    """Read as 0, the blank row makes five reconnects of the step from 0 to 5."""
    assert _reconnects_of(tmp_path, [(0, 0, ""), (30, 1, 5), (45, 1, ""), (60, 1, 5)]) == (0.0, None)


def test_a_file_with_no_counter_keeps_the_edges_and_says_so(tmp_path):
    old = [(0, 1, ""), (10, 0, ""), (20, 1, "")]
    new = [(30, 1, 1), (40, 0, 1), (60, 1, 3)]
    rate, note = _reconnects_of(tmp_path, old, new)
    assert rate == 3.0, "one edge in the old file, two steps of the counter in the new one"
    assert note == (
        "1 of 2 LINK files hold no reconnect counter for this device, so only the changes between two rows "
        "are counted there"
    )


def test_the_report_prints_the_note_of_each_night_that_has_one():
    a = _profile("2026-07-26", "AA:01", {"H10": {**_cells(-60.0, -70.0), "reconnects_note": "why A"}})
    b = _profile("2026-07-27", "AA:02", {"H10": {**_cells(-60.0, -70.0), "reconnects_note": None}})
    lines = adapter_ab.render(adapter_ab.compare(a, b)).splitlines()
    assert "  H10, night A: why A." in lines
    assert not [ln for ln in lines if "night B" in ln and "None" in ln]


def test_a_link_file_from_before_the_column_reads_with_no_counter(tmp_path):
    p = tmp_path / "Tepna_20260726220000_LINK.csv"
    p.write_text("Phone timestamp;device;connected;rssi_dbm\n2026-07-26T22:00:00.000;H10;1;-60\n")
    ts = dt.datetime(2026, 7, 26, 22, 0, tzinfo=dt.timezone.utc).timestamp()
    assert timeline.read_link_rows(str(tmp_path)) == {"H10": [(ts, 1, -60.0, None, str(p))]}
    assert timeline.read_link_samples(str(tmp_path)) == {"H10": [(ts, 1, -60.0)]}


def test_reconnects_count_edges_not_connected_samples(tmp_path):
    """A radio that holds one link and one that reconnects forty times can post the same RSSI."""
    base = dt.datetime(2026, 7, 26, 22, 0)
    seq = [1, 1, 0, 0, 1, 1, 0, 1]  # two 0->1 edges after the first connect
    rows = [_row(base + dt.timedelta(minutes=30 * i), c, -70, epoch="") for i, c in enumerate(seq)]
    p = adapter_ab.night_profile(_link(tmp_path, "2026-07-26", rows, stamp="adapter=X hci=hci0"), DEV)
    h = p["devices"]["H10"]
    assert h["reconnects_per_h"] is not None
    assert round(h["reconnects_per_h"] * 3.5) == 2, "two rising edges over a 3.5 h span"


def test_compare_reports_b_minus_a_and_the_sign_is_documented(tmp_path):
    """Positive Δrssi must mean B heard the sensor MORE strongly, or every reading of the table is
    backwards."""
    a = adapter_ab.night_profile(
        _link(
            tmp_path,
            "2026-07-25",
            [_row(dt.datetime(2026, 7, 25, 22, 0) + dt.timedelta(seconds=30 * i), 1, -80) for i in range(6)],
            stamp="adapter=A hci=hci0",
        ),
        DEV,
    )
    b = adapter_ab.night_profile(
        _link(
            tmp_path,
            "2026-07-26",
            [_row(dt.datetime(2026, 7, 26, 22, 0) + dt.timedelta(seconds=30 * i), 1, -70) for i in range(6)],
            stamp="adapter=B hci=hci2",
        ),
        DEV,
    )
    c = adapter_ab.compare(a, b)
    row = c["rows"][0]
    assert row["d_rssi_median"] == 10.0, "B at -70 vs A at -80 is +10 dB for B"
    assert "B − A" in adapter_ab.render(c)


def test_the_report_states_what_a_single_night_pair_cannot_settle(tmp_path):
    """An observational A/B differs in body position, room, battery and strap fit as well as radio.
    A report that omits that invites a 2 dB difference to be read as a finding."""
    a = adapter_ab.night_profile(
        _link(tmp_path, "2026-07-25", [_row(dt.datetime(2026, 7, 25, 22, 0), 1, -70)], stamp="adapter=A hci=hci0"), DEV
    )
    b = adapter_ab.night_profile(
        _link(tmp_path, "2026-07-26", [_row(dt.datetime(2026, 7, 26, 22, 0), 1, -70)], stamp="adapter=B hci=hci2"), DEV
    )
    txt = adapter_ab.render(adapter_ab.compare(a, b))
    assert "SUGGESTIVE" in txt and "body position" in txt


def test_a_TIED_delta_prints_zero_and_never_the_not_measured_dash(tmp_path):
    """🔴 ABSENCE IS NULL (`CLAUDE.md` §∅). `compare` rounds each median to 0.1 dB, so two nights
    that tie give a delta of exactly `0.0` — a measured reading. A truthiness test printed the dash
    this table reserves for an absent measurement, so a comparison that ran read as one that never
    happened (Shrike #9526)."""
    a = adapter_ab.night_profile(
        _link(
            tmp_path,
            "2026-07-25",
            [_row(dt.datetime(2026, 7, 25, 22, 0) + dt.timedelta(seconds=30 * i), 1, -72.5) for i in range(2)],
            stamp="adapter=A hci=hci0",
        ),
        DEV,
    )
    b = adapter_ab.night_profile(
        _link(
            tmp_path,
            "2026-07-26",
            [_row(dt.datetime(2026, 7, 26, 22, 0) + dt.timedelta(seconds=30 * i), 1, -72.5) for i in range(2)],
            stamp="adapter=B hci=hci2",
        ),
        DEV,
    )
    cmp_ = adapter_ab.compare(a, b)
    row = cmp_["rows"][0]
    assert row["d_rssi_median"] == 0.0 and row["d_rssi_p10"] == 0.0, "two tied nights differ by zero"
    txt = adapter_ab.render(cmp_)
    assert "0.0" in txt, "a tie is a measured delta, and the table prints it"
    assert "—" not in txt, "the dash belongs to an absent measurement alone"


# ── the table itself: every cell, measured or absent ──────────────────────────────────────────
def _profile(night, adapter, devices):
    """The shape `night_profile` returns, built by hand so ONE SIDE of a device can be absent.

    `night_profile` reads one night, so it cannot produce a device that only one adapter heard.
    `compare` walks the union of both nights, and that union is where the absent side appears."""
    return {"night": night, "adapter": [f"adapter={adapter} hci=hci0"], "devices": devices}


def _cells(med, p10):
    return {"rssi_median": med, "rssi_p10": p10, "frac_below_85": 0.125, "reconnects_per_h": 1.5}


def test_a_one_sided_device_prints_the_dash_and_a_measured_cell_prints_its_value():
    """🔴 ABSENCE IS NULL (`CLAUDE.md` §∅). A device that only one adapter heard has NO reading on
    the other side, and no delta can exist for it. The table owes the dash in those cells and the
    measured value in every other one. Each row is asserted whole: `str(None)` and `"{}".format(None)`
    both render the word `None`, which a reader takes for a value rather than for an absence."""
    a = _profile("2026-07-25", "A", {"H10": _cells(-70.0, -80.0), "CC:DD": _cells(-70.0, -80.0)})
    b = _profile("2026-07-26", "B", {"AA:BB": _cells(-66.0, -76.0), "CC:DD": _cells(-64.0, -76.0)})
    txt = adapter_ab.render(adapter_ab.compare(a, b))
    assert "None" not in txt, "the word None names no measurement: an absence prints the dash"
    lines = {ln.split()[0]: ln.split() for ln in txt.splitlines() if ln.startswith("  ") and "/" in ln}
    assert lines["CC:DD"] == ["CC:DD", "-70.0/-64.0", "6.0", "-80.0/-76.0", "4.0", "0.125/0.125", "1.5/1.5"], lines
    assert lines["H10"] == ["H10", "-70.0/—", "—", "-80.0/—", "—", "0.125/—", "1.5/—"], lines
    assert lines["AA:BB"] == ["AA:BB", "—/-66.0", "—", "—/-76.0", "—", "—/0.125", "—/1.5"], lines


def test_the_column_header_names_each_column_in_its_own_case():
    """The header is this table's contract with its reader. `test_the_stamp_does_not_break_the_
    column_header` above pins a reader that takes a first line verbatim, and every grep for a column
    is case-sensitive. So each cell is pinned, and a re-cased column cannot pass unobserved."""
    a = _profile("2026-07-25", "A", {"H10": _cells(-70.0, -80.0)})
    b = _profile("2026-07-26", "B", {"H10": _cells(-64.0, -76.0)})
    header = adapter_ab.render(adapter_ab.compare(a, b)).splitlines()[3]
    for cell in ("device", "rssi med A/B", "Δmed", "p10 A/B", "Δp10", "<-85dBm A/B", "recon/h A/B"):
        assert cell in header, f"the header lost the column {cell!r}: {header!r}"


def _profile_with_timeline(tmp_path, monkeypatch, devices, tl_devices):
    monkeypatch.setattr(timeline, "build", lambda night_dir, devs: {"devices": tl_devices})
    base = dt.datetime(2026, 7, 26, 22, 0)
    rows = [_row(base + dt.timedelta(seconds=30 * i), 1, -60) for i in range(3)]
    return adapter_ab.night_profile(_link(tmp_path, "2026-07-26", rows, stamp="adapter=X hci=hci0"), devices)


def test_a_nameless_device_keeps_the_coverage_the_timeline_measured(tmp_path, monkeypatch):
    """The row of a nameless device sits under its address. The coverage lookup must still find the
    timeline's entry for that device, not answer `{}` as if it held no stream."""
    dev = [{"name": None, "device_id": "02849638", "address": "AA", "streams": []}]
    tl = [{"name": None, "address": "AA", "streams": {"ecg": {"coverage_pct": 97.5}}}]
    p = _profile_with_timeline(tmp_path, monkeypatch, dev, tl)
    assert p["devices"]["AA"]["coverage_pct"] == {"ecg": 97.5}


def test_coverage_is_null_when_the_timeline_holds_no_entry_and_empty_when_it_found_no_stream(tmp_path, monkeypatch):
    """`{}` says "examined, no stream"; None says "not examined". The two must stay apart."""
    p = _profile_with_timeline(tmp_path, monkeypatch, DEV, [])
    assert p["devices"]["H10"]["coverage_pct"] is None
    (tmp_path / "b").mkdir()
    p = _profile_with_timeline(tmp_path / "b", monkeypatch, DEV, [{"name": "H10", "address": "AA", "streams": {}}])
    assert p["devices"]["H10"]["coverage_pct"] == {}


def _raw(t, dev, conn, rssi, addr=""):
    return f"{t:%Y-%m-%dT%H:%M:%S.000};{dev};{conn};{rssi};80;;;;{addr}\n"


def test_every_field_of_a_profile_is_exact_for_four_devices_of_known_shape(tmp_path, monkeypatch):
    """One night, four devices, every published number pinned. H10 gathers its samples from its
    address, its name and an alias; VER has six samples, where the 10th and 11th percentiles part;
    ONE has a single sample and so no span; NONE has no sample at all. The night directory arrives
    with a trailing slash and a name that ends in X."""
    monkeypatch.setattr(timeline, "build", lambda night_dir, devices: {"devices": []})
    base = dt.datetime(2026, 7, 26, 22, 0)
    at = [0, 900, 1800, 2700, 3600, 4500, 5400, 6300, 7620]
    conn = [1, 1, 0, 1, 1, 0, 0, 1, 0]  # 2 rising edges; the first sample connects, the last does not
    rssi = [-60.5, -61.37, -85, -62, -85.5, -70, -58, -61, -59]
    keys = [("A-ADDR", "AA"), ("H10", ""), ("OLD", "")] * 3
    rows = [_raw(base + dt.timedelta(seconds=s), k[0], c, r, k[1]) for s, c, r, k in zip(at, conn, rssi, keys)]
    rows += [
        _raw(base + dt.timedelta(seconds=600 * i), "VER", c, r, "BB")
        for i, (c, r) in enumerate(zip([0, 1, 1, 1, 1, 1], [-70, -72, -74, -76, -78, -80]))
    ]
    rows += [_raw(base, "ONE", 1, -66, "CC")]
    devices = [
        {"name": "H10", "address": "AA", "name_aliases": ["OLD"]},
        {"name": "VER", "address": "BB"},
        {"name": "ONE", "address": "CC"},
        {"name": "NONE", "address": "DD"},
    ]
    night = _link(tmp_path, "2026-07-26X", rows, stamp="adapter=X hci=hci0") + "/"
    p = adapter_ab.night_profile(night, devices)
    assert p["night"] == "2026-07-26X"
    assert p["adapter"] == ["adapter=X hci=hci0"]
    keys = ("rssi_median", "rssi_p10", "rssi_worst", "frac_below_85", "connected_frac", "reconnects_per_h")
    none = dict.fromkeys((*keys, "reconnects_note"), None)
    note = (
        "1 of 1 LINK files hold no reconnect counter for this device, so only the changes between two rows "
        "are counted there"
    )
    assert p["devices"] == {
        # 2 edges over 7620 s; 5 of 9 connected; 2 of 9 at or below -85 dBm
        "H10": {
            "samples": 9,
            "rssi_median": -61.4,
            "rssi_p10": -85.0,
            "rssi_worst": -85.5,
            "frac_below_85": 0.222,
            "connected_frac": 0.556,
            "reconnects_per_h": 0.94,
            "reconnects_note": note,
            "coverage_pct": None,
        },
        # 1 edge over 3000 s; 5 of 6 connected
        "VER": {
            "samples": 6,
            "rssi_median": -75.0,
            "rssi_p10": -80.0,
            "rssi_worst": -80.0,
            "frac_below_85": 0.0,
            "connected_frac": 0.833,
            "reconnects_per_h": 1.2,
            "reconnects_note": note,
            "coverage_pct": None,
        },
        "ONE": {
            **none,
            "reconnects_note": note,
            "samples": 1,
            "rssi_median": -66.0,
            "rssi_p10": -66.0,
            "rssi_worst": -66.0,
            "frac_below_85": 0.0,
            "connected_frac": 1.0,
            "coverage_pct": None,
        },
        "NONE": {**none, "samples": 0, "coverage_pct": None},
    }


# ── the pairs that hold no answer ─────────────────────────────────────────────────────────────


def _stamped(night, *stamps):
    return {"night": night, "adapter": list(stamps) or None, "devices": {"H10": _cells(-70.0, -80.0)}}


_A = _stamped("2026-07-25", "adapter=AA:01 hci=hci0")
_B = _stamped("2026-07-26", "adapter=AA:02 hci=hci0")


@pytest.mark.parametrize(
    ("a", "b", "why"),
    [
        (_A, _B, []),
        (
            _A,
            _stamped("2026-07-26", "adapter=aa:01 hci=hci2"),
            ["both nights name one radio (AA:01): their difference is not a difference of radios"],
        ),
        (
            _stamped("2026-07-25", "adapter=AA:03 hci=hci1", "adapter=AA:01 hci=hci0"),
            _B,
            ["2026-07-25 names 2 radios (AA:01, AA:03): no row says which one heard it"],
        ),
        (
            _A,
            _stamped("2026-07-26", "adapter=AA:02 hci=hci0", "adapter=AA:04 hci=hci1"),
            ["2026-07-26 names 2 radios (AA:02, AA:04): no row says which one heard it"],
        ),
        (_A, _stamped("2026-07-26"), ["2026-07-26 names no radio: no adapter address in its LINK files"]),
        (
            _stamped("2026-07-25", "adapter=default hci=hci0"),
            _stamped("2026-07-26", "adapter=default hci=hci1"),
            [
                "2026-07-25 names no radio: no adapter address in its LINK files",
                "2026-07-26 names no radio: no adapter address in its LINK files",
            ],
        ),
        (
            _stamped("2026-07-25", "adapter= hci=hci0"),
            _B,
            ["2026-07-25 names no radio: no adapter address in its LINK files"],
        ),
    ],
)
def test_a_pair_that_cannot_answer_which_radio_is_refused_by_its_reason(a, b, why):
    assert adapter_ab.refusals(a, b) == why
    got = adapter_ab.compare(a, b)
    assert got["refused"] == why
    assert (got["rows"] is None) == bool(why), "a refused pair has no rows, which is not an empty comparison"
    txt = adapter_ab.render(got)
    assert [ln for ln in txt.splitlines() if "NOT COMPARED" in ln] == [f"  NOT COMPARED — {w}." for w in why]
    assert ("Δmed" in txt) != bool(why), "no table under a refusal"
    assert (a["night"] in txt, b["night"] in txt) == (True, True)


def test_one_radio_that_came_back_under_another_index_is_one_radio():
    """The hci indices change places when a controller restarts. The address does not."""
    a = _stamped("2026-07-25", "adapter=AA:01 hci=hci0", "adapter=AA:01 hci=hci2")
    assert adapter_ab.refusals(a, _B) == []


def test_the_report_states_the_limit_of_the_stamp():
    txt = adapter_ab.render(adapter_ab.compare(_A, _B))
    assert "The stamp names the radio of the box when each LINK file opened." in txt
    assert "a change of adapter after that, is not in it." in txt


def test_each_difference_of_a_row_comes_from_its_own_field_with_two_decimals():
    a = _profile("2026-07-25", "A", {"H10": _cells(-70.0, -80.0)})
    b = _profile(
        "2026-07-26",
        "B",
        {"H10": {"rssi_median": -66.004, "rssi_p10": -79.0, "frac_below_85": 0.25, "reconnects_per_h": 1.0}},
    )
    (row,) = adapter_ab.compare(a, b)["rows"]
    assert {k: v for k, v in row.items() if k.startswith("d_")} == {
        "d_rssi_median": 4.0,
        "d_rssi_p10": 1.0,
        "d_frac_below_85": 0.12,
        "d_reconnects_per_h": -0.5,
    }


def test_the_name_of_a_radio_is_all_text_after_the_first_equals_sign():
    assert adapter_ab._radios({"adapter": ["adapter=AA=01 hci=hci0"]}) == {"AA=01"}


def test_the_rows_of_the_edges_and_the_counter_count_one_reconnect_once(tmp_path):
    """A file has a row for each edge and a timed row. The edge rows are no samples here."""
    d = tmp_path / "2026-07-26"
    d.mkdir()
    head = "Phone timestamp;device;connected;rssi_dbm;link_epoch;event\n"
    rows = [("22:00", 1, 4, ""), ("22:10", 0, 4, "disconnect"), ("22:11", 1, 5, "connect"), ("23:00", 1, 5, "")]
    body = "".join(f"2026-07-26T{t}:00.000;H10;{c};-60;{e};{ev}\n" for t, c, e, ev in rows)
    (d / "Tepna_20260726220000_LINK.csv").write_text(head + body)
    h = adapter_ab.night_profile(str(d), DEV)["devices"]["H10"]
    assert (h["samples"], h["reconnects_per_h"], h["reconnects_note"]) == (2, 1.0, None)


def test_a_row_that_ends_before_the_counter_has_no_counter(tmp_path):
    p = tmp_path / "Tepna_20260726220000_LINK.csv"
    p.write_text("Phone timestamp;device;connected;rssi_dbm;link_epoch\n2026-07-26T22:00:00.000;H10;1;-60\n")
    ts = dt.datetime(2026, 7, 26, 22, 0, tzinfo=dt.timezone.utc).timestamp()
    assert timeline.read_link_rows(str(tmp_path)) == {"H10": [(ts, 1, -60.0, None, str(p))]}
