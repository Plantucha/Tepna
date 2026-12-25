# tepna-capture — tests/test_adapter_hci.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""`adapter_hci` — the pre-stated rule over the per-poll rows, the sidecar's honesty about absence, the
watchdog writing a row per radio every poll (report only), and the nightly `adapter-hci` verdict beside
the other two. Every object through verdict.js."""

from __future__ import annotations

import asyncio
import json
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import adapter_hci as H  # noqa: E402
import capture  # noqa: E402
import nightqc  # noqa: E402
from test_capture_runners import _dev, _run, _stop_after  # noqa: E402
from test_verdict import js_validate  # noqa: E402

T0 = 1_700_000_000_000
PIN = "AA:BB:CC:DD:E0:24"
OTHER = "AA:BB:CC:DD:E0:33"


def ok(v, status):
    r = js_validate(v)
    assert r["ok"], r["errors"]
    assert v["status"] == status and v["gate"] == "adapter-hci" and v["scope"] == "internal"
    return v


def _rows(flags, mac=PIN, hci="hci0", pinned=True, up=True):
    return [H.parse_row(H.row(T0 + i * 60_000, hci, mac, pinned, up, f, 10)) for i, f in enumerate(flags)]


# ── the row format: absence is empty, never 0 ─────────────────────────────────────────────────────
def test_row_writes_tri_state_as_empty_for_none_and_round_trips():
    r = H.row(T0 + 0.7, "hci1", "aa:bb:cc:dd:ee:ff", False, None, False, 12.9)
    assert r == f"{T0};hci1;AA:BB:CC:DD:EE:FF;0;;0;12;"
    back = H.parse_row(r)
    assert back == {
        "probed_ms": T0,
        "hci": "hci1",
        "mac": "AA:BB:CC:DD:EE:FF",
        "pinned": False,
        "up": None,
        "responds": False,
        "probe_ms": 12,
        "bluez_lists": None,
    }
    # a synthesized row timed no probe: empty on disk, None back — never a measured 0 ms
    r0 = H.row(T0, "", "aa:bb:cc:dd:ee:ff", True, None, None, None)
    assert r0 == f"{T0};;AA:BB:CC:DD:EE:FF;1;;;;"
    assert H.parse_row(r0)["probe_ms"] is None
    assert H.parse_row(H.HEADER) is None and H.parse_row("") is None and H.parse_row("x;y") is None
    assert H.parse_row("abc;hci0;M;1;1;1;1") is None, "a torn line is None, not a crash"


def test_a_duration_for_a_probe_that_never_ran_is_written_empty_and_round_trips():
    """0 ms is the FASTEST POSSIBLE probe, so it cannot also mean "nothing was probed"
    (§∅). This column used to write `str(int(probe_ms))` unconditionally, so the two synthesized
    rows and the pinned row the recorder does not re-probe all published a measured 0."""
    r = H.row(T0, "", PIN, True, None, None, None)
    assert r == f"{T0};;{PIN};1;;;;", "the duration is empty, beside the two empty tri-states"
    assert H.parse_row(r)["probe_ms"] is None, "and it reads back as absent, not as 0"
    assert H.parse_row(r)["up"] is None, "the row still parses — an empty duration drops no row"
    assert H.row(T0, "hci1", PIN, True, True, True, 0.4) == f"{T0};hci1;{PIN};1;1;1;0;", (
        "a probe that cost under a millisecond still writes its measured 0, beside two measured "
        "tri-states — every column of a fully measured row, so no column may be read from a constant"
    )


def test_parse_row_declines_a_line_it_cannot_read_and_strips_the_newline_only():
    """The width guard in `parse_row` stands between a torn last line and a wrong night verdict. Its
    width and its stripping each need a witness.

    Each assertion below separates one surviving mutant of that guard. The mutants read the field
    count as another number, or its test as an equality, and they read `rstrip` as a stripper of letters, or of
    whitespace, as well as of newlines."""
    assert H.parse_row(f"{T0};hci0;{PIN};1;1;1") is None, "six fields is not a row"
    assert H.parse_row(f"{T0};hci0;{PIN};1;1;1;3;1;9") is None, "nine is not a row either"
    assert H.parse_row(f"{T0};hci0;{PIN};1;1;1;12X") is None, (
        "a torn duration is declined — `rstrip` takes the NEWLINE off the line, never a digit's "
        "neighbour, so no character class turns garbage into a measurement"
    )
    assert H.parse_row(f"{T0};hci0;{PIN};1;1;1;12\n")["probe_ms"] == 12, "and it does take the newline"
    assert H.parse_row(f"{T0};hci0;{PIN};1;1;1; \n") is None, (
        "a duration column of ONE SPACE is a torn line, never an absent probe — a `rstrip` widened "
        "to whitespace empties that column, and an empty column reads as `probe_ms: None` (§∅)"
    )


def test_append_rows_writes_the_header_once_and_never_raises(tmp_path, caplog):
    assert H.append_rows(str(tmp_path), [H.row(T0, "hci0", PIN, True, True, True, 1)]) is True
    assert H.append_rows(str(tmp_path), [H.row(T0 + 1, "hci0", PIN, True, True, True, 1)]) is True
    lines = (tmp_path / H.FILE_NAME).read_text().splitlines()
    assert lines[0] == H.HEADER and len(lines) == 3
    assert H.append_rows("", [H.row(T0, "hci0", PIN, True, True, True, 1)]) is False, "no root, no journal"
    assert H.append_rows(str(tmp_path), []) is False
    import logging

    with caplog.at_level("WARNING"):
        assert (
            H.append_rows(
                str(tmp_path / "missing" / "dir"),
                [H.row(T0, "hci0", PIN, True, True, True, 1)],
                log=logging.getLogger("t"),
            )
            is False
        )
    assert any("could not append" in r.getMessage() for r in caplog.records)
    assert H.append_rows(str(tmp_path / "missing" / "dir"), [H.row(T0, "hci0", PIN, True, True, True, 1)]) is False, (
        "no logger: still no raise"
    )


def test_read_rows_filters_to_the_window_and_is_empty_when_the_file_is_absent(tmp_path):
    assert H.read_rows(str(tmp_path), 0, 10**15) == []
    H.append_rows(
        str(tmp_path), [H.row(T0 + i * 60_000, "hci0", PIN, True, True, True, 1) for i in range(5)] + ["torn;line"]
    )
    got = H.read_rows(str(tmp_path), T0 + 60_000, T0 + 180_000)
    assert [r["probed_ms"] for r in got] == [T0 + 60_000, T0 + 120_000, T0 + 180_000]


# ── the pre-stated rule ───────────────────────────────────────────────────────────────────────────
def test_runs_counts_the_longest_false_run_and_isolated_misses_skipping_none():
    assert H._runs([True, True, True]) == (0, 0, 0)
    assert H._runs([True, False, True]) == (1, 1, 1)
    assert H._runs([False, False, True, False]) == (2, 1, 3)
    assert H._runs([True, False, None, False, True]) == (2, 0, 2), "None neither extends nor breaks a run"
    assert H._runs([None, None]) == (0, 0, 0)
    assert H._runs([True, False]) == (1, 1, 1), "a trailing single miss is isolated"


def test_an_isolated_miss_before_a_hole_is_still_counted_after_the_hole():
    """Osprey #20330 S1. One miss, an answer, one miss, then a hole and one more miss: three isolated
    misses. A count that the hole sets, where it must add, forgets the miss that closed before the
    hole and gives 2."""
    at = [0, 60_000, 120_000, 120_000 + H.RUN_BREAK_MS + 1]
    assert H._runs([False, True, False, False], at) == (1, 3, 3)


def test_every_probe_answered_is_PASS_over_every_radio():
    v = ok(
        H.verdict_object(
            _rows([True] * 5) + _rows([True] * 5, mac=OTHER, hci="hci1", pinned=False), night="2026-09-22"
        ),
        "PASS",
    )
    assert v["population"] == {"checked": 2, "eligible": 2, "excluded": 0}
    assert v["result"]["radios"][PIN]["pinned"] is True and v["result"]["radios"][OTHER]["unanswered"] == 0
    assert "2026-09-22" in v["evidence"]


def test_two_consecutive_unanswered_polls_is_FAIL_naming_the_radio_the_run_and_the_times():
    rows = _rows([True, False, False, True]) + _rows([True] * 4, mac=OTHER, hci="hci1", pinned=False)
    v = ok(H.verdict_object(rows), "FAIL")
    assert "hci0 AA:BB:CC:DD:E0:24 (pinned): 2 of 4 polls unanswered, longest run 2" in v["reason"]
    assert f"first at {T0 + 60_000} ms, last at {T0 + 120_000} ms" in v["reason"]
    assert v["result"]["radios"][PIN]["longest_run"] == 2 and OTHER not in v["reason"]


def test_an_isolated_miss_is_SHORTFALL_not_a_conviction():
    v = ok(H.verdict_object(_rows([True, False, True, True])), "SHORTFALL")
    assert "1 isolated unanswered poll(s) of 4" in v["reason"]
    assert f"hci0 {PIN} (pinned): 1 isolated" in v["reason"], "a reason names the radio it convicts"


def test_a_FAIL_outranks_a_SHORTFALL_on_another_radio():
    rows = _rows([False, False, True]) + _rows([True, False, True], mac=OTHER, hci="hci1", pinned=False)
    v = ok(H.verdict_object(rows), "FAIL")
    assert OTHER not in v["reason"] and v["result"]["radios"][OTHER]["isolated_misses"] == 1


def test_the_UNKNOWN_reason_NAMES_an_absent_radio_instead_of_blaming_hciconfig():
    """`determinable == 0` has two causes and the reason asserted one of them for both: a host with no
    usable `hciconfig`, or a radio that was NOT ON THE BUS to be asked. The rows tell them apart with
    no new column — `absent_polls == polls` (Tern batch 32 row H1). The two send a reader to different
    boxes: one is a host to install a tool on, the other is a radio to go and plug back in."""
    v = ok(H.verdict_object(_rows([None, None, None], hci="")), "UNKNOWN")
    assert PIN in v["reason"] and "(pinned)" in v["reason"], v["reason"]
    assert "absent from the bus at every poll" in v["reason"], v["reason"]
    assert "hciconfig" not in v["reason"], "the tool was blamed for a radio that was not there"
    assert v["result"]["radios"][PIN]["absent_polls"] == 3, "the count the reason reads"

    v = ok(H.verdict_object(_rows([None, None, None])), "UNKNOWN")
    assert "hciconfig absent or unparseable all night" in v["reason"], v["reason"]
    assert PIN not in v["reason"], "a radio that WAS on the bus must not be named as absent"


def test_a_TWO_RADIO_reason_is_read_WHOLE_separator_and_pinned_mark_included():
    """🔴 THE REASON STRING IS THE DELIVERABLE OF THIS PR, so it gets read whole and not by `in`.

    Every other assertion here tests one radio and asks whether a substring is present. Three pieces of
    the text then go unobserved, and the mutation gate found all three on PR #6631:

      * the `", "` between two absent radios. A separator of `XX, XX` names no address a reader can
        search for in `bluetoothctl`, and each `in` check still passes.
      * the `' (pinned)'` conditional. A mutant that marks EVERY radio as pinned keeps the mark where
        one test looks for it. The mark decides where the reader goes: a pinned radio that went absent
        is a config that names a radio the box no longer has, and an unpinned one is any dongle.
      * the `"; "` between two radios in the FAIL and SHORTFALL reasons.

    So the three reasons are compared whole, with two radios and only one of them pinned."""
    absent = H.verdict_object(_rows([None] * 3, hci="") + _rows([None] * 3, mac=OTHER, hci="", pinned=False))
    assert ok(absent, "UNKNOWN")["reason"] == (
        "2 radio(s) probed 6 time(s) and no probe was determinable — "
        f"{PIN} (pinned), {OTHER} absent from the bus at every poll, so no probe reached a controller"
    ), absent["reason"]

    both_dead = _rows([False, False, True]) + _rows([False, False, True], mac=OTHER, hci="hci1", pinned=False)
    assert ok(H.verdict_object(both_dead), "FAIL")["reason"] == (
        f"hci0 {PIN} (pinned): 2 of 3 polls unanswered, longest run 2, first at {T0} ms, "
        f"last at {T0 + 60_000} ms; "
        f"hci1 {OTHER}: 2 of 3 polls unanswered, longest run 2, first at {T0} ms, "
        f"last at {T0 + 60_000} ms"
    ), H.verdict_object(both_dead)["reason"]

    both_missed = _rows([True, False, True]) + _rows([True, False, True], mac=OTHER, hci="hci1", pinned=False)
    assert ok(H.verdict_object(both_missed), "SHORTFALL")["reason"] == (
        f"hci0 {PIN} (pinned): 1 isolated unanswered poll(s) of 3; hci1 {OTHER}: 1 isolated unanswered poll(s) of 3"
    ), H.verdict_object(both_missed)["reason"]


def test_a_radio_whose_every_probe_was_undeterminable_is_excluded_and_all_such_is_UNKNOWN():
    rows = _rows([True, True]) + _rows([None, None], mac=OTHER, hci="hci1", pinned=False)
    v = ok(H.verdict_object(rows), "PASS")
    assert v["population"] == {"checked": 1, "eligible": 2, "excluded": 1}
    v = ok(H.verdict_object(_rows([None, None, None])), "UNKNOWN")
    assert "no probe was determinable" in v["reason"] and v["population"] == {
        "checked": 0,
        "eligible": 1,
        "excluded": 1,
    }


def test_no_rows_is_NOT_RUN_never_PASS():
    v = ok(H.verdict_object([]), "NOT_RUN")
    assert v["result"] is None and H.FILE_NAME in v["reason"]


def test_the_sample_judges_exactly_two_radios_over_ten_minutes_with_one_missed_probe(monkeypatch):
    """The adoption gate reads this object, so its night is pinned row by row: the addresses are
    synthetic ones, one radio misses the eighth poll, and the caller names the night as synthetic."""
    seen, flags, real_row = [], [], H.row
    monkeypatch.setattr(H, "row", lambda *a: flags.append(a[3]) or real_row(*a))
    monkeypatch.setattr(H, "verdict_object", lambda rows, **kw: seen.append((rows, kw)) or {"v": 1})
    assert H.verdict_sample() == {"v": 1}
    # `row` writes None and False as the same "0", so the flag is read where it is passed
    assert [type(f) for f in flags] == [bool] * 20
    t0 = 1_700_000_000_000

    def want(i, hci, mac, pinned, responds, ms):
        return {
            "probed_ms": t0 + i * 60_000,
            "hci": hci,
            "mac": mac,
            "pinned": pinned,
            "up": True,
            "responds": responds,
            "probe_ms": ms,
            "bluez_lists": None,
        }

    pinned = [want(i, "hci0", "AA:BB:CC:DD:E0:24", True, i != 7, 12) for i in range(10)]
    other = [want(i, "hci1", "AA:BB:CC:DD:E0:33", False, True, 9) for i in range(10)]
    assert seen == [(pinned + other, {"night": "<synthetic>", "root": "<synthetic>"})]


def test_sample_is_the_shortfall_shape_and_the_cli_prints_it(capsys):
    ok(H.verdict_sample(), "SHORTFALL")
    import subprocess

    r = subprocess.run(
        [
            sys.executable,
            os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "adapter_hci.py"),
            "--verdict-sample",
        ],
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert r.returncode == 0 and ok(json.loads(r.stdout), "SHORTFALL")["gate"] == "adapter-hci"


# ── nightqc: the third object, from the night's session window ────────────────────────────────────
def _night(tmp_path):
    root = tmp_path / "root"
    night = root / "captures" / "2026-09-22"
    night.mkdir(parents=True)
    return root, night


def test_nightqc_reads_the_rows_inside_the_session_window_only(tmp_path):
    root, night = _night(tmp_path)
    H.append_rows(str(root), [H.row(T0 + i * 60_000, "hci0", PIN, True, True, i not in (3, 4), 1) for i in range(10)])
    inside = {"sessions": [{"start": T0 // 1000, "end": T0 // 1000 + 9 * 60}]}
    # The timer reader is stubbed: left to its default it asks the HOST's systemctl, and the test then
    # depends on whichever units the machine running it has (Tern batch 30, row adapter_hci-1).
    timer = lambda: (None, None)  # noqa: E731
    v = ok(nightqc.adapter_hci_verdict(str(night), inside, sniffer_timer=timer), "FAIL")
    assert v["result"]["polls"] == 10 and v["evidence"][2] == "2026-09-22"
    before = {"sessions": [{"start": T0 // 1000 - 3600, "end": T0 // 1000 - 60}]}
    assert ok(nightqc.adapter_hci_verdict(str(night), before, sniffer_timer=timer), "NOT_RUN")["result"] is None
    assert ok(nightqc.adapter_hci_verdict(str(night), {"sessions": []}, sniffer_timer=timer), "NOT_RUN")
    assert ok(nightqc.adapter_hci_verdict(str(night), {}, sniffer_timer=timer), "NOT_RUN")


def test_nightqc_a_malformed_session_is_UNKNOWN_never_a_verdict(tmp_path):
    root, night = _night(tmp_path)
    v = ok(
        nightqc.adapter_hci_verdict(
            str(night), {"sessions": [{"start": "x", "end": 1}]}, sniffer_timer=lambda: (None, None)
        ),
        "UNKNOWN",
    )
    assert "ValueError" in v["reason"]


# ── the watchdog: a row per radio every poll, pinned verdict reused, report only ──────────────────
def _watchdog_rig(monkeypatch, tmp_path, *, other_responds=False):
    probed: list[str] = []

    async def hci():
        return "hci0"

    async def is_up(_h):
        return True

    async def responds(h):
        probed.append(h)
        return other_responds

    async def adapters():
        return [
            {"hci": "hci0", "mac": PIN, "up": True},
            {"hci": "hci1", "mac": OTHER, "up": True},
            {"hci": "", "mac": "", "up": True},
        ]

    monkeypatch.setattr(capture, "adapter_hci", hci)
    monkeypatch.setattr(capture, "_adapter_is_up", is_up)
    monkeypatch.setattr(capture, "_adapter_responds", responds)
    monkeypatch.setattr(capture, "list_adapters", adapters)

    async def btctl(_script, timeout=8):
        return ""  # no "Connected: yes" → no phantom link, and no real bluetoothctl session

    async def bluez_address(mac):
        return (mac or "").upper() or None  # BlueZ lists the configured address: the Sena/Intel case

    # THE LAST TWO HOST SEAMS OF THIS RIG, stubbed on 2026-12-02 (Tern batch 30, row adapter_hci-2).
    # The watchdog clears a phantom link through `bonding._btctl`, and it resolves the pin through
    # `bonding.bluez_address`, which reads BlueZ over D-Bus. Unstubbed, this rig opened a real
    # bluetoothctl session on the machine that ran the suite, so its recorder rows described that box.
    monkeypatch.setattr(capture.bonding, "_btctl", btctl)
    monkeypatch.setattr(capture.bonding, "bluez_address", bluez_address)
    cfg = {
        "root": str(tmp_path),
        "watchdog": {
            "enabled": True,
            "interval_sec": 1,
            "grace_checks": 5,
            "max_adapter_cycles": 1,
            "recover_checks": 1,
            "deaf_scan_sec": 0,
        },
        "devices": [_dev(name="H10")],
    }
    capture.STATUS["devices"]["H10"] = {"connected": True, "address": "AA:BB:CC:DD:E0:1A", "last_error": None}
    cfg["_probed"] = probed
    return cfg


def test_the_recorder_writes_one_row_per_radio_reusing_the_pinned_verdict_and_publishes_status(
    tmp_path, monkeypatch, caplog
):
    cfg = _watchdog_rig(monkeypatch, tmp_path)
    with caplog.at_level("WARNING"):
        rows = _run(capture._record_adapter_hci(cfg, "hci0", True, True))
    assert [(r["hci"], r["mac"], r["pinned"], r["responds"]) for r in rows] == [
        ("hci0", PIN, True, True),
        ("hci1", OTHER, False, False),
    ]
    lines = (tmp_path / H.FILE_NAME).read_text().splitlines()
    assert lines[0] == H.HEADER and len(lines) == 3 and lines[1].split(";")[1:4] == ["hci0", PIN, "1"]
    assert capture.STATUS["adapter_hci"][OTHER] == {
        "hci": "hci1",
        "pinned": False,
        "up": True,
        "responds": False,
        "bluez_lists": True,
    }
    assert any("REPORTED, not reset" in r.getMessage() and "hci1" in r.getMessage() for r in caplog.records)
    assert cfg["_probed"] == ["hci1"], (
        "the pinned radio's round trip is taken once by the watchdog, not again by the recorder"
    )


def test_a_failed_enumeration_still_writes_the_pinned_radio_s_measured_row(tmp_path, monkeypatch):
    cfg = _watchdog_rig(monkeypatch, tmp_path)

    async def boom():
        raise RuntimeError("hciconfig exploded")

    monkeypatch.setattr(capture, "list_adapters", boom)
    monkeypatch.setattr(capture, "ADAPTER", PIN)
    rows = _run(capture._record_adapter_hci(cfg, "hci0", False, False))
    assert rows == [
        {
            "probed_ms": rows[0]["probed_ms"],
            "hci": "hci0",
            "mac": PIN,
            "pinned": True,
            "up": False,
            "responds": False,
            "probe_ms": None,
            "bluez_lists": None,
        },
        # L3: the poll had no radio list, so it carries the unenumerated marker.
        {
            "probed_ms": rows[0]["probed_ms"],
            "hci": "",
            "mac": "",
            "pinned": False,
            "up": None,
            "responds": None,
            "probe_ms": None,
            "bluez_lists": None,
        },
    ]
    assert (tmp_path / H.FILE_NAME).read_text().count("\n") == 3


def test_no_pinned_radio_and_no_root_records_nothing_and_raises_nothing(tmp_path, monkeypatch):
    cfg = _watchdog_rig(monkeypatch, tmp_path)
    cfg["root"] = ""
    rows = _run(capture._record_adapter_hci(cfg, None, False, None))
    assert [r["mac"] for r in rows] == [PIN, OTHER] and not (tmp_path / H.FILE_NAME).exists()


@pytest.mark.sets_capture_events  # `_stop_after` sets _STOP as the scenario's end; the fixture resets it
def test_the_watchdog_calls_the_recorder_every_poll(tmp_path, monkeypatch):
    cfg = _watchdog_rig(monkeypatch, tmp_path, other_responds=True)
    _stop_after(monkeypatch, 3)
    _run(capture.adapter_watchdog(PIN, cfg))
    lines = (tmp_path / H.FILE_NAME).read_text().splitlines()
    assert len(lines) >= 1 + 2 * 2, lines  # header + (pinned + other) per poll, at least two polls
    v = ok(H.verdict_object(H.read_rows(str(tmp_path), 0, 10**15), night="rig", root=str(tmp_path)), "PASS")
    assert v["population"]["eligible"] == 2


# ── the sniffer: a recorded decision in `result`, never a verdict of its own ──────────────────────
class _Said:
    """What `systemctl` printed, and the exit code the reader must ignore."""

    def __init__(self, stdout: str, returncode: int = 1):
        self.stdout, self.returncode = stdout, returncode


def test_the_sniffer_state_table_is_pre_stated_over_every_tri_state_pair():
    table = {
        (True, True): "armed",
        (True, False): "armed",
        (True, None): "armed",
        (False, True): "armed",
        (None, True): "armed",
        (False, False): "inert",
        (False, None): "unknown",
        (None, False): "unknown",
        (None, None): "unknown",
    }
    for (enabled, active), state in table.items():
        b = H.sniffer_block(enabled, active)
        assert b["state"] == state, (enabled, active, b)
        assert b["enabled"] is enabled and b["active"] is active, "the inputs travel with the verdict"
        assert (b["why"] is None) is (state != "unknown"), b
    assert H.sniffer_block(None, None)["state"] != "inert", "an unread timer is not a disabled one"


def test_the_unknown_reason_names_both_inputs_and_the_decision_it_cannot_vouch_for():
    why = H.sniffer_block(None, False)["why"]
    assert "enabled=None" in why and "active=False" in why
    assert H.SNIFF_DECISION["id"] in why, "a reason says which ruling is left unevidenced"


def test_the_block_cites_the_decision_and_hands_out_a_copy_of_it():
    b = H.sniffer_block(False, False, radios_on_hci=4)
    assert b == {
        "unit": "tepna-sniff.timer",
        "state": "inert",
        "enabled": False,
        "active": False,
        "radios_on_hci": 4,
        "decision": dict(H.SNIFF_DECISION),
        "why": None,
    }
    assert b["decision"]["doc"].endswith("-BRIEF.md") and "SNIFFER" in b["decision"]["doc"]
    b["decision"]["id"] = "D9"
    assert H.SNIFF_DECISION["id"] != "D9", "the constant is copied out, never handed out"


def test_the_timer_reader_answers_on_the_word_never_on_the_exit_code():
    said = {"is-enabled": "disabled", "is-active": "inactive"}

    def run(argv):
        assert argv[0] == "systemctl" and argv[2] == H.SNIFF_UNIT, argv
        return _Said(said[argv[1]] + "\n")

    assert H.sniffer_timer(run=run) == (False, False), "a non-zero exit saying `disabled` is disabled"
    said["is-enabled"], said["is-active"] = "enabled", "active"
    assert H.sniffer_timer(run=run) == (True, True)
    said["is-enabled"] = "static"
    assert H.sniffer_timer(run=run) == (None, True), "a third word is unread, never False"


def test_a_reader_that_raises_is_unread_not_disabled():
    def boom(_argv):
        raise FileNotFoundError("systemctl")

    assert H.sniffer_timer(run=boom) == (None, None)
    assert H.sniffer_block(*H.sniffer_timer(run=boom))["state"] == "unknown"


def test_the_default_reader_shells_out_and_an_absent_unit_is_never_inert():
    # No injected runner: the real `systemctl` path. Either answer is honest — no systemd at all raises
    # and reads (None, None), and a systemd that never heard of the unit prints nothing for `is-enabled`.
    enabled, active = H.sniffer_timer(f"tepna-no-such-unit-{os.getpid()}.timer")
    assert enabled is None, enabled
    assert H.sniffer_block(enabled, active)["state"] == "unknown", "an absent unit is not an inert one"


def test_the_sniffer_moves_neither_status_nor_reason_nor_population():
    rows = _rows([True, False, False, True])
    base = ok(H.verdict_object(rows), "FAIL")
    assert base["result"]["sniffer"]["state"] == "unknown", "unread by default, never inert"
    for enabled, active in ((False, False), (True, False), (None, None)):
        v = ok(H.verdict_object(rows, sniff_enabled=enabled, sniff_active=active), "FAIL")
        assert v["status"] == base["status"] and v["reason"] == base["reason"]
        assert v["population"] == base["population"]
        assert v["result"]["sniffer"]["state"] == H.sniffer_block(enabled, active)["state"]


def test_radios_on_hci_counts_the_radios_that_answered_not_the_determinable_ones():
    rows = _rows([True, True]) + _rows([False, False], mac=OTHER, hci="hci1", pinned=False)
    v = ok(H.verdict_object(rows, sniff_enabled=False, sniff_active=False), "FAIL")
    assert v["result"]["radios"][OTHER]["determinable"] == 2, "an all-False radio is determinable"
    assert v["result"]["sniffer"]["radios_on_hci"] == 1, "and it answered nothing"
    v = ok(H.verdict_object(_rows([None, None]), sniff_enabled=False, sniff_active=False), "UNKNOWN")
    assert v["result"]["sniffer"]["radios_on_hci"] == 0


def test_a_night_with_no_rows_keeps_no_result_even_once_the_timer_was_read():
    v = ok(H.verdict_object([], sniff_enabled=False, sniff_active=False), "NOT_RUN")
    assert v["result"] is None, "nothing was examined, so there is nothing to report about the sniffer"


def test_nightqc_reads_the_timer_once_and_a_night_with_no_rows_never_asks_the_box(tmp_path):
    root, night = _night(tmp_path)
    H.append_rows(str(root), [H.row(T0 + i * 60_000, "hci0", PIN, True, True, True, 1) for i in range(3)])
    calls: list[int] = []

    def timer():
        calls.append(1)
        return (False, False)

    inside = {"sessions": [{"start": T0 // 1000, "end": T0 // 1000 + 180}]}
    v = ok(nightqc.adapter_hci_verdict(str(night), inside, sniffer_timer=timer), "PASS")
    assert v["result"]["sniffer"] == H.sniffer_block(False, False, radios_on_hci=1)
    assert len(calls) == 1
    assert ok(nightqc.adapter_hci_verdict(str(night), {"sessions": []}, sniffer_timer=timer), "NOT_RUN")
    assert len(calls) == 1, "no rows means no result, so the box is never asked"


# ── the rule's own reads, in scope because this branch changed these functions ────────────────────
def test_the_default_runner_asks_systemctl_for_captured_text_under_a_timeout(monkeypatch):
    # The default reader is the one the box uses, so its arguments are part of the rule: without
    # `capture_output` and `text` there is no word to read, and without a timeout a wedged systemctl
    # hangs the nightly verdict. `subprocess` is imported inside the function, so patching the module
    # attribute reaches it.
    import subprocess

    seen: list[tuple] = []

    def fake(argv, **kw):
        seen.append((list(argv), kw))
        return _Said("enabled\n" if argv[1] == "is-enabled" else "active\n", 0)

    monkeypatch.setattr(subprocess, "run", fake)
    assert H.sniffer_timer() == (True, True)
    assert [a for a, _ in seen] == [
        ["systemctl", "is-enabled", H.SNIFF_UNIT],
        ["systemctl", "is-active", H.SNIFF_UNIT],
    ]
    assert all(kw == {"capture_output": True, "text": True, "timeout": 10} for _, kw in seen), seen


def test_the_evidence_names_the_sidecar_under_the_root_it_was_read_from():
    v = ok(H.verdict_object(_rows([True, True]), night="2026-09-22", root="/srv/cap"), "PASS")
    assert v["evidence"] == [H.TOOL, os.path.join("/srv/cap", H.FILE_NAME), "2026-09-22"]


def test_a_radio_takes_its_hci_name_from_the_LAST_poll_not_an_earlier_one():
    # Re-enumeration moves a radio between hci names mid-night; the report says where it ended up.
    rows = [
        H.parse_row(H.row(T0 + i * 60_000, h, PIN, True, True, True, 10))
        for i, h in enumerate(("hci0", "hci1", "hci2"))
    ]
    v = ok(H.verdict_object(rows), "PASS")
    assert v["result"]["radios"][PIN]["hci"] == "hci2"


def test_one_determinable_poll_is_enough_to_be_checked():
    v = ok(H.verdict_object(_rows([True, None])), "PASS")
    assert v["result"]["radios"][PIN]["determinable"] == 1
    assert v["population"] == {"checked": 1, "eligible": 1, "excluded": 0}


def test_an_unpinned_radio_is_never_named_pinned():
    v = ok(H.verdict_object(_rows([True, False, False], mac=OTHER, hci="hci1", pinned=False)), "FAIL")
    assert v["reason"].startswith(f"hci1 {OTHER}: ")
    assert "(pinned)" not in v["reason"]


def test_nightqc_trims_a_trailing_slash_before_it_names_the_night(tmp_path):
    root, night = _night(tmp_path)
    H.append_rows(str(root), [H.row(T0, "hci0", PIN, True, True, True, 1)])
    inside = {"sessions": [{"start": T0 // 1000, "end": T0 // 1000 + 60}]}
    v = ok(nightqc.adapter_hci_verdict(str(night) + "/", inside, sniffer_timer=lambda: (False, False)), "PASS")
    assert v["evidence"] == [H.TOOL, os.path.join(str(root), H.FILE_NAME), "2026-09-22"]


def test_nightqc_the_window_start_is_seconds_and_leaves_earlier_rows_out(tmp_path):
    root, night = _night(tmp_path)
    H.append_rows(str(root), [H.row(T0 + i * 60_000, "hci0", PIN, True, True, True, 1) for i in range(10)])
    late = {"sessions": [{"start": T0 // 1000 + 5 * 60, "end": T0 // 1000 + 9 * 60}]}
    v = ok(nightqc.adapter_hci_verdict(str(night), late, sniffer_timer=lambda: (False, False)), "PASS")
    assert v["result"]["polls"] == 5, "the five rows before the window start are not this night's"


def test_nightqc_hands_the_two_timer_facts_over_in_order(tmp_path):
    root, night = _night(tmp_path)
    H.append_rows(str(root), [H.row(T0, "hci0", PIN, True, True, True, 1)])
    inside = {"sessions": [{"start": T0 // 1000, "end": T0 // 1000 + 60}]}
    v = ok(nightqc.adapter_hci_verdict(str(night), inside, sniffer_timer=lambda: (True, False)), "PASS")
    assert v["result"]["sniffer"]["enabled"] is True and v["result"]["sniffer"]["active"] is False
    assert v["result"]["sniffer"]["state"] == "armed", "enabled alone arms it"


def test_nightqc_a_crash_still_names_the_sidecar_it_was_reading(tmp_path):
    root, night = _night(tmp_path)
    v = ok(nightqc.adapter_hci_verdict(str(night), {"sessions": [{"start": "x", "end": 1}]}), "UNKNOWN")
    assert v["evidence"][:2] == [H.TOOL, os.path.join(str(root), H.FILE_NAME)]


# ── a VANISHED pin reaches the night's artifact — residue `2026-11-01-a-vanished-radio-reconnects-on-
# the-bluez-default`. The decision site is wired in the watchdog (#4264); these pin the REPORT half,
# whose gap was that a pin which left the bus fell out of the population entirely and read exactly
# like a box that pins nothing. ────────────────────────────────────────────────────────────────────
def _only_other(monkeypatch):
    """Enumeration that lists one radio and NOT the pin — the bus after the dongle was pulled."""

    async def adapters():
        return [{"hci": "hci1", "mac": OTHER, "up": True}]

    monkeypatch.setattr(capture, "list_adapters", adapters)


def test_a_pin_enumeration_does_not_list_gets_its_own_row_with_both_probes_null(tmp_path, monkeypatch):
    cfg = _watchdog_rig(monkeypatch, tmp_path)
    _only_other(monkeypatch)
    rows = _run(capture._record_adapter_hci(cfg, None, None, None, pinned_mac=PIN))
    gone = [r for r in rows if r["mac"] == PIN]
    assert len(gone) == 1, f"the configured pin must reach exactly one row: {rows}"
    assert gone[0]["hci"] == "" and gone[0]["pinned"] is True
    assert gone[0]["up"] is None and gone[0]["responds"] is None, "no controller was asked, so neither is 0"
    # The empties survive the CSV, which is what the night's reader sees.
    line = next(x for x in (tmp_path / H.FILE_NAME).read_text().splitlines() if PIN in x)
    assert line.split(";")[1] == "" and line.split(";")[4] == "" and line.split(";")[5] == ""
    assert capture.STATUS["adapter_hci"][PIN] == {
        "hci": "",
        "pinned": True,
        "up": None,
        "responds": None,
        "bluez_lists": None,
    }


def test_an_enumerated_pin_that_did_not_resolve_is_still_named_pinned(tmp_path, monkeypatch):
    # The pin is ON the bus and the resolve missed this poll. Identity is the MAC: naming it unpinned
    # is how a whole night read as a box with no pin, and a second absent row would double-count it.
    cfg = _watchdog_rig(monkeypatch, tmp_path)
    rows = _run(capture._record_adapter_hci(cfg, None, None, None, pinned_mac=PIN))
    mine = [r for r in rows if r["mac"] == PIN]
    assert len(mine) == 1 and mine[0]["pinned"] is True and mine[0]["hci"] == "hci0"


def test_the_measured_fallback_row_keys_on_the_hci_not_on_the_pinned_flag(tmp_path, monkeypatch):
    # REGRESSION GUARD for the flag above: enumeration lists the pin's MAC under another hciN, so
    # `any(r["pinned"])` is already True. Reading that would drop the caller's MEASURED verdict for
    # the radio it actually probed, which is the one the recovery ladder acts on.
    cfg = _watchdog_rig(monkeypatch, tmp_path)
    rows = _run(capture._record_adapter_hci(cfg, "hci9", False, False, pinned_mac=PIN))
    assert [r["hci"] for r in rows if r["mac"] == PIN] == ["hci0", "hci9"]
    assert [r["responds"] for r in rows if r["hci"] == "hci9"] == [False]


def test_a_vanished_pin_keeps_the_name_its_last_present_poll_measured_and_counts_the_absence():
    rows = _rows([True, True]) + [H.parse_row(H.row(T0 + 120_000, "", PIN, True, None, None, 0))]
    v = ok(H.verdict_object(rows), "PASS")
    p = v["result"]["radios"][PIN]
    assert p["hci"] == "hci0", "the last poll that FOUND it names it, not the poll that found nothing"
    assert (p["polls"], p["determinable"], p["absent_polls"]) == (3, 2, 1)
    assert p["unanswered"] == 0, "a radio that was gone did not fail a probe it was never asked"


def test_a_pin_absent_beside_a_healthy_radio_joins_the_population_and_moves_no_status():
    rows = _rows([True, True], mac=OTHER, hci="hci1", pinned=False) + [
        H.parse_row(H.row(T0 + i * 60_000, "", PIN, True, None, None, 0)) for i in range(2)
    ]
    v = ok(H.verdict_object(rows), "PASS")
    assert v["population"] == {"checked": 1, "eligible": 2, "excluded": 1}
    assert v["result"]["radios"][PIN]["absent_polls"] == 2
    assert v["result"]["radios"][PIN]["hci"] == "", "it was never seen, so it has no name to report"


def test_a_pin_gone_all_night_with_no_other_radio_is_UNKNOWN_never_a_pass():
    rows = [H.parse_row(H.row(T0 + i * 60_000, "", PIN, True, None, None, 0)) for i in range(3)]
    v = ok(H.verdict_object(rows), "UNKNOWN")
    assert v["population"] == {"checked": 0, "eligible": 1, "excluded": 1}
    assert "no probe was determinable" in v["reason"]


def test_row_writes_a_true_up_and_parse_row_reads_an_empty_last_field_with_its_newline():
    assert H.row(T0, "hci0", "aa:bb:cc:dd:ee:ff", True, True, False, 5) == f"{T0};hci0;AA:BB:CC:DD:EE:FF;1;1;0;5;"
    back = H.parse_row(H.row(T0, "", "aa:bb:cc:dd:ee:ff", True, None, None, None) + "\n")
    assert back is not None and back["probe_ms"] is None, (
        "the trailing newline is stripped before the empty field is read"
    )
    assert H.parse_row(f"{T0};hci0;M;1;1;1;X") is None, (
        "only the newline is stripped, so a stray letter is a torn field"
    )
    assert H.parse_row(f"{T0};probed_ms;M;1;1;1;5")["hci"] == "probed_ms", "only the first field names the header"
    assert H.parse_row(f"{T0};hci0;M;1;1;1;5;9") is None, "an eighth field that is no tri-state is torn"


def test_each_convicted_radio_is_one_reason_clause_and_clauses_join_on_a_semicolon():
    """The FAIL and SHORTFALL reasons list one clause per radio. A reader splits them on "; "."""
    other = dict(mac=OTHER, hci="hci1", pinned=False)
    for marks, status in (([True, False, False, True], "FAIL"), ([True, False, True, True], "SHORTFALL")):
        v = ok(H.verdict_object(_rows(marks) + _rows(marks, **other)), status)
        parts = v["reason"].split("; ")
        assert sorted(p.split(" ")[0] for p in parts) == ["hci0", "hci1"], v["reason"]
        assert all(p.endswith(" ms" if status == "FAIL" else " of 4") for p in parts), v["reason"]


def test_the_no_determinable_probe_reason_counts_probes_not_marker_rows():
    """API sweep, 2026-12-13, capture-host/adapter_hci.py:326. A marker row names no radio, and the
    result object already counts it apart. The reason now gives the same probe count as `polls`."""
    markers = _rows([None] * 3, mac="", hci="")
    v = ok(H.verdict_object(_rows([None]) + markers), "UNKNOWN")
    assert v["reason"].startswith("1 radio(s) probed 1 time(s) and no probe was determinable"), v["reason"]
    assert v["result"]["polls"] == 1 and v["result"]["unenumerated_polls"] == 3, v["result"]


# ── a hole ends a run of misses (board #19406, U24-4) ───────────────────────────────────────────────
def test_a_run_of_misses_does_not_continue_across_a_hole_in_time():
    gap = H.RUN_BREAK_MS
    assert gap == 300_000
    assert H._runs([False, False], [0, 60_000]) == (2, 0, 2)
    assert H._runs([False, False], [0, gap]) == (2, 0, 2), "at the bound the run still holds"
    assert H._runs([False, False], [0, gap + 1]) == (1, 2, 2)
    assert H._runs([False, None, False], [0, 60_000, 120_000]) == (2, 0, 2), "a near None keeps the run"
    assert H._runs([False, False, False], [0, 60_000, 60_000 + gap + 1]) == (2, 1, 3)
    assert H._runs([False, False, False], [0, gap + 1, gap + 60_001]) == (2, 1, 3)
    assert H._runs([False, True, False], [0, 60_000, 2 * gap]) == (1, 2, 2)
    # the bound is from the False before, not from the start of the run
    assert H._runs([False, False, False], [0, gap - 1, 2 * gap - 2]) == (3, 0, 3)


def test_two_misses_with_the_radio_off_the_bus_between_them_are_two_isolated_misses():
    """A miss, 358 polls with the radio off the bus, a miss: this read FAIL with a run of 2."""
    rows = _rows([True, False]) + [
        H.parse_row(H.row(T0 + (2 + i) * 60_000, "", PIN, True, None, None, None)) for i in range(358)
    ]
    rows += [
        H.parse_row(H.row(T0 + (360 + i) * 60_000, "hci0", PIN, True, True, f, 10)) for i, f in enumerate([False, True])
    ]
    v = ok(H.verdict_object(rows), "SHORTFALL")
    r = v["result"]["radios"][PIN]
    assert (r["longest_run"], r["isolated_misses"], r["unanswered"], r["absent_polls"]) == (1, 2, 2, 358)


def test_two_misses_with_no_row_for_six_hours_between_them_are_two_isolated_misses():
    rows = [H.parse_row(H.row(T0 + t, "hci0", PIN, True, True, False, 10)) for t in (0, 6 * 3_600_000)]
    v = ok(H.verdict_object(rows), "SHORTFALL")
    assert v["result"]["radios"][PIN]["isolated_misses"] == 2


def test_two_adjacent_misses_still_fail():
    assert ok(H.verdict_object(_rows([True, False, False, True])), "FAIL")["result"]["radios"][PIN]["longest_run"] == 2


# ── a poll that read no MAC opens no second radio (board #19406, U24 N6) ────────────────────────────
def test_a_radio_whose_mac_is_empty_at_some_polls_stays_one_radio():
    rows = [
        H.parse_row(H.row(T0 + i * 60_000, "hci0", "" if i in (2, 5, 6) else PIN, True, True, True, 10))
        for i in range(10)
    ]
    v = ok(H.verdict_object(rows), "PASS")
    assert v["population"] == {"checked": 1, "eligible": 1, "excluded": 0}
    assert list(v["result"]["radios"]) == [PIN] and v["result"]["radios"][PIN]["polls"] == 10


def test_a_row_with_no_mac_stays_apart_when_its_hci_name_carried_two_macs():
    macs = [PIN, OTHER, ""]
    rows = [H.parse_row(H.row(T0 + i * 60_000, "hci0", m, False, True, True, 10)) for i, m in enumerate(macs)]
    v = ok(H.verdict_object(rows), "PASS")
    assert sorted(v["result"]["radios"]) == sorted([PIN, OTHER, "hci0"])


# ── the limit of a run follows the poll interval of the night (board #23573, B2) ─────────────────
@pytest.mark.parametrize("step_s", [60, 301, 600])
def test_a_radio_that_is_dead_all_night_FAILS_at_each_permitted_interval(step_s):
    rows = [H.parse_row(H.row(T0 + i * step_s * 1000, "hci0", PIN, True, True, False, 6000)) for i in range(40)]
    v = ok(H.verdict_object(rows), "FAIL")
    assert v["result"]["radios"][PIN]["longest_run"] == 40
    assert v["result"]["run_break_ms"] == max(300_000, 5 * step_s * 1000)


@pytest.mark.parametrize(
    "times, want",
    [
        ([], 300_000),
        ([[0, 600_000, 1_200_000]], 300_000),  # two gaps: the interval is not known
        ([[0, 600_000, 1_200_000, 1_800_000]], 3_000_000),
        ([[0, 600_000], [5, 600_005], [9, 600_009]], 3_000_000),  # the gaps of one radio each, never across two
        ([[0, 100_000, 200_000, 300_000, 99_000_000]], 500_000),  # one hole does not move the median
        ([[0, 10_000, 20_000, 30_000]], 300_000),
        ([[0, 1_000, 201_000, 401_000, 601_000]], 1_000_000),  # nor does one short gap
        ([[0, 9_000_000, 18_000_000, 27_000_000]], 3_000_000),  # a hole is never its own interval
        ([[0, 100_000, 200_000, 400_000, 600_000]], 1_000_000),  # four gaps: the third of them, not the second
    ],
)
def test_the_run_limit_is_five_median_gaps_inside_two_bounds(times, want):
    assert H.run_break_ms(times) == want


def test_the_upper_bound_is_five_polls_of_the_longest_permitted_interval():
    import settings_schema

    longest = settings_schema.SETTINGS["watchdog.interval_sec"][2]
    assert H.RUN_BREAK_MAX_MS == H.RUN_BREAK_POLLS * longest * 1000


@pytest.mark.parametrize("text, want", [("", None), ("1", True), ("0", False), ("2", None), ("x", None), ("01", None)])
def test_a_damaged_tri_state_field_is_no_answer(text, want):
    assert H._untri(text) is want


# ── what BlueZ says, beside the two kernel answers (Tern #24134, vigil 2026-12-24) ─────────────────
def _bluez_says(monkeypatch, answer, asked):
    async def many(hcis):
        asked.append(list(hcis))
        if isinstance(answer, Exception):
            raise answer
        return dict.fromkeys(hcis, answer)

    monkeypatch.setattr(capture.bonding, "radios_unlisted", many)


@pytest.mark.parametrize("unlisted, lists", [(True, False), (False, True), (None, None)])
def test_the_roster_says_whether_bluez_lists_each_radio(tmp_path, monkeypatch, unlisted, lists):
    cfg, asked = _watchdog_rig(monkeypatch, tmp_path, other_responds=True), []
    _bluez_says(monkeypatch, unlisted, asked)
    _run(capture._record_adapter_hci(cfg, "hci0", True, True, pinned_mac=PIN, pinned_unlisted=unlisted))
    got = capture.STATUS["adapter_hci"]
    assert {m: got[m]["bluez_lists"] for m in (PIN, OTHER)} == {PIN: lists, OTHER: lists}
    assert got[PIN]["up"] is True and got[PIN]["responds"] is True, "the kernel answers stay as measured"
    assert asked == [["hci1"]], "the caller holds the answer for the pinned radio"


def test_the_pinned_row_takes_the_callers_answer_and_not_the_other_radios(tmp_path, monkeypatch):
    cfg = _watchdog_rig(monkeypatch, tmp_path, other_responds=True)
    _bluez_says(monkeypatch, False, [])
    _run(capture._record_adapter_hci(cfg, "hci0", True, True, pinned_mac=PIN, pinned_unlisted=True))
    got = capture.STATUS["adapter_hci"]
    assert (got[PIN]["bluez_lists"], got[OTHER]["bluez_lists"]) == (False, True)


def test_a_failed_bluez_question_loses_that_field_only(tmp_path, monkeypatch, caplog):
    cfg = _watchdog_rig(monkeypatch, tmp_path, other_responds=True)
    _bluez_says(monkeypatch, RuntimeError("bus gone"), [])
    rows = _run(capture._record_adapter_hci(cfg, "hci0", True, True, pinned_mac=PIN, pinned_unlisted=False))
    got = capture.STATUS["adapter_hci"]
    assert (got[PIN]["bluez_lists"], got[OTHER]["bluez_lists"]) == (True, None)
    assert len(rows) == 2 and "bus gone" in caplog.text


def test_the_watchdog_gives_the_row_the_answer_it_acts_on(tmp_path, monkeypatch):
    cfg, asked = _watchdog_rig(monkeypatch, tmp_path, other_responds=True), []

    async def unlisted(hci):
        asked.append(hci)
        return True

    monkeypatch.setattr(capture.bonding, "radio_unlisted", unlisted)
    given = []

    async def record(*_a, **kw):
        given.append((list(asked), kw["pinned_unlisted"]))
        raise asyncio.CancelledError

    monkeypatch.setattr(capture, "_record_adapter_hci", record)
    with pytest.raises(asyncio.CancelledError):
        _run(asyncio.wait_for(capture.adapter_watchdog(PIN, cfg), 10))
    assert given == [(["hci0"], True)]


# ── what BlueZ says of each radio, in the row and in the night verdict (Tern #24191) ──────────────
OLD_HEADER = "probed_ms;hci;mac;pinned;up;responds;probe_ms"


def _said(flags, *, responds=True, mac=PIN, hci="hci0", step=60_000):
    """Rows of one radio through the writer and the parser: every probe answered, BlueZ says `flags`."""
    return [H.parse_row(H.row(T0 + i * step, hci, mac, mac == PIN, True, responds, 9, f)) for i, f in enumerate(flags)]


@pytest.mark.parametrize("lists, cell", [(True, "1"), (False, "0"), (None, "")])
def test_a_row_carries_what_bluez_says_and_reads_it_back(lists, cell):
    line = H.row(T0, "hci0", PIN, True, True, True, 9, lists)
    assert line == f"{T0};hci0;{PIN};1;1;1;9;{cell}"
    assert H.parse_row(line)["bluez_lists"] is lists


def test_an_old_file_reads_null_and_its_verdict_does_not_change(tmp_path):
    """A row from before the column. ∅ Nobody asked BlueZ, so no count of BlueZ is 0."""
    for flags, status in (([1, 1, 1], "PASS"), ([1, 0, 1], "SHORTFALL"), ([1, 0, 0], "FAIL")):
        old = [f"{T0 + i * 60_000};hci0;{PIN};1;1;{f};9" for i, f in enumerate(flags)]
        (tmp_path / H.FILE_NAME).write_text("\n".join([OLD_HEADER, *old]) + "\n")
        rows = H.read_rows(str(tmp_path), T0, T0 + 600_000)
        assert [r["bluez_lists"] for r in rows] == [None] * 3
        v = ok(H.verdict_object(rows, night="n", root="r"), status)
        assert "BlueZ" not in json.dumps(v["reason"])
        radio = v["result"]["radios"][PIN]
        assert radio["bluez_polls"] == 0
        for k in ("unlisted", "longest_unlisted_run", "isolated_unlisted", "first_unlisted_ms", "last_unlisted_ms"):
            assert radio[k] is None, k


@pytest.mark.parametrize("old", [f"{OLD_HEADER}\n", f"{OLD_HEADER}\n{T0};hci0;{PIN};1;1;1;9\n"])
def test_an_old_file_gets_the_new_header_one_time_and_keeps_its_bytes(tmp_path, old):
    p = tmp_path / H.FILE_NAME
    p.write_text(old)
    new = [H.row(T0 + i * 60_000, "hci0", PIN, True, True, True, 9, True) for i in (1, 2)]
    for r in new:
        assert H.append_rows(str(tmp_path), [r])
    assert p.read_text() == old + "\n".join([H.HEADER, *new]) + "\n"
    got = [r["bluez_lists"] for r in H.read_rows(str(tmp_path), T0, T0 + 600_000)]
    assert got == [None] * (old.count("\n") - 1) + [True, True], "one file, both kinds of row"


def test_a_long_old_file_gets_one_new_header(tmp_path):
    p = tmp_path / H.FILE_NAME
    p.write_text("\n".join([OLD_HEADER] + [f"{T0 + i};hci0;{PIN};1;1;1;9" for i in range(50)]) + "\n")
    for i in range(60, 63):
        assert H.append_rows(str(tmp_path), [H.row(T0 + i, "hci0", PIN, True, True, True, 9, True)])
    assert p.read_text().count(H.HEADER + "\n") == 1


def test_a_radio_that_answers_and_that_bluez_does_not_list_for_two_polls_is_FAIL():
    v = ok(H.verdict_object(_said([True, False, False, None, True]), night="n", root="r"), "FAIL")
    assert (
        f"hci0 {PIN} (pinned): not listed by BlueZ at 2 of 4 polls, longest run 2, first at {T0 + 60_000} ms, last at {T0 + 120_000} ms"
        in v["reason"]
    )
    assert "unanswered" not in v["reason"], "every probe answered"
    radio = v["result"]["radios"][PIN]
    assert (radio["bluez_polls"], radio["unlisted"], radio["longest_unlisted_run"]) == (4, 2, 2)
    assert (radio["first_unlisted_ms"], radio["last_unlisted_ms"]) == (T0 + 60_000, T0 + 120_000)


def test_one_poll_not_listed_is_SHORTFALL_and_none_is_no_verdict():
    v = ok(H.verdict_object(_said([True, False, True]), night="n", root="r"), "SHORTFALL")
    assert "not listed by BlueZ at 1 isolated poll(s) of 3" in v["reason"] and "unanswered" not in v["reason"]
    assert v["result"]["radios"][PIN]["isolated_unlisted"] == 1
    v = ok(H.verdict_object(_said([True, True]), night="n", root="r"), "PASS")
    assert v["result"]["radios"][PIN]["unlisted"] == 0, "BlueZ was asked, so 0 is measured"
    ok(H.verdict_object(_said([None, None]), night="n", root="r"), "PASS")


def test_a_hole_in_the_polls_splits_the_run_of_bluez():
    rows = _said([False, False], step=H.RUN_BREAK_MS + 1)
    v = ok(H.verdict_object(rows, night="n", root="r"), "SHORTFALL")
    assert f"hci0 {PIN} (pinned): not listed by BlueZ at 2 isolated poll(s) of 2" in v["reason"]


def test_the_two_witnesses_never_join_and_one_reason_names_both():
    """One unanswered poll beside one unlisted poll is two single misses and no run."""
    a, b = _said([True], responds=False)[0], _said([True, False])[1]
    v = ok(H.verdict_object([a, b], night="n", root="r"), "SHORTFALL")
    assert "1 isolated unanswered poll(s) of 2" in v["reason"]
    assert "not listed by BlueZ at 1 isolated poll(s) of 2" in v["reason"]
    v = ok(H.verdict_object(_said([False, False], responds=False), night="n", root="r"), "FAIL")
    assert "2 of 2 polls unanswered" in v["reason"] and "not listed by BlueZ at 2 of 2 polls" in v["reason"]


def test_a_radio_that_bluez_does_not_list_is_in_the_population_with_no_probe_answer():
    v = ok(H.verdict_object(_said([False, False], responds=None), night="n", root="r"), "FAIL")
    assert v["population"]["checked"] == 1
    v = ok(H.verdict_object(_said([True, True], responds=None), night="n", root="r"), "UNKNOWN")
    assert v["population"]["checked"] == 0, "a listed radio with no probe answer stays not examined"


def test_the_recorder_writes_what_bluez_says_of_each_radio(tmp_path, monkeypatch):
    cfg = _watchdog_rig(monkeypatch, tmp_path, other_responds=True)
    _bluez_says(monkeypatch, False, [])
    rows = _run(capture._record_adapter_hci(cfg, "hci0", True, True, pinned_mac=PIN, pinned_unlisted=True))
    disk = H.read_rows(str(tmp_path), 0, 1 << 62)
    assert {r["mac"]: r["bluez_lists"] for r in disk} == {PIN: False, OTHER: True}
    assert {r["mac"]: r["bluez_lists"] for r in rows} == {PIN: False, OTHER: True}


@pytest.mark.parametrize("flags, status", [([False, False, True], "FAIL"), ([False, True, True], "SHORTFALL")])
def test_the_criterion_names_bluez_when_bluez_alone_caused_the_status(flags, status):
    v = ok(H.verdict_object(_said(flags), night="n", root="r"), status)
    assert v["criterion"] == {
        "name": "consecutive_unlisted_polls",
        "threshold": 1,
        "unit": "polls",
        "direction": "lte",
    }
    if status == "FAIL":  # a single missed probe on another radio did not cause the FAIL
        other = _rows([True, False, True], mac=OTHER, hci="hci1", pinned=False)
        v = ok(H.verdict_object(_said(flags) + other, night="n", root="r"), "FAIL")
        assert v["criterion"]["name"] == "consecutive_unlisted_polls"


@pytest.mark.parametrize("flags, status", [([False, False, True], "FAIL"), ([False, True, True], "SHORTFALL")])
def test_the_criterion_keeps_its_name_when_the_probe_caused_the_status_alone_or_with_bluez(flags, status):
    both = [{**r, "responds": r["bluez_lists"]} for r in _said(flags)]
    for rows in (_rows(flags), both):
        v = ok(H.verdict_object(rows, night="n", root="r"), status)
        assert v["criterion"]["name"] == "consecutive_unanswered_polls"
    assert "not listed by BlueZ" in v["reason"], "the last night held both causes"
    v = ok(H.verdict_object(_said([True, True]), night="n", root="r"), "PASS")
    assert v["criterion"]["name"] == "consecutive_unanswered_polls"


@pytest.mark.parametrize(
    "content, owed",
    [
        ("\n", True),  # one empty line: no header at all
        (H.HEADER + "\n", False),
        # The first `;` stands 513 bytes before the end, so the read of 512 bytes leaves it out.
        (";" * H.HEADER.count(";") + "x" * (512 - H.HEADER.count(";")) + "\n", True),
        (";" * H.HEADER.count(";") + "x" * (511 - H.HEADER.count(";")) + "\n", False),
    ],
)
def test_the_header_check_reads_the_last_line_in_the_last_512_bytes(tmp_path, content, owed):
    p = tmp_path / H.FILE_NAME
    p.write_text(content, encoding="utf-8")
    assert H._header_owed(str(p)) is owed


def test_the_rows_are_written_as_utf8_whatever_the_locale_says(tmp_path, monkeypatch):
    asked, real = [], open

    def spy(path, mode="r", **kw):
        asked.append((mode, kw.get("encoding")))
        return real(path, mode, **kw)

    monkeypatch.setattr(H, "open", spy, raising=False)
    assert H.append_rows(str(tmp_path), ["x"]) is True
    assert ("a", "utf-8") in asked
