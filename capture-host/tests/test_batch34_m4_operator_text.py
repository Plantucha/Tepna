# tepna-capture — tests/test_batch34_m4_operator_text.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""Tern batch 34 · M4 — the text an operator reads, pinned whole.

Shrike item 69 planted 280 survivors over capture-host ranks 26-30. Nine rows sit in three modules,
and each one is a line the operator reads (or an argv a daemon runs) that a plant changed with no
test red. The code at each site is correct; these tests pin it by VALUE, not by `in`.
"""

import datetime as dt
import os
import sys
import types

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import ble_series as BS  # noqa: E402
import devfloors as D  # noqa: E402
import pytest  # noqa: E402
import verity_sdk_config as VT  # noqa: E402
import yaml  # noqa: E402

BASE = """root: /data/tepna
devices:
  - name: VERITY-01
    address: AA:BB:CC:DD:EE:FF
    streams: [ppg, acc, ppi, hr]
    rates:
      ppg: 55
"""


def _lines(text: str) -> list[str]:
    return text.splitlines(keepends=True)


# ── devfloors.py rows 1-3 ─────────────────────────────────────────────────────────────────────────


def test_row1_the_unread_files_are_listed_with_a_comma_and_a_space():
    rows, unreadable = D.survey("ruff>=0.16.9\n", lambda name: {"ruff": "0.16.9"}.get(name))
    line = D.note(rows, unreadable, D.MET, ["a.txt", "b.txt"])
    assert line.endswith(", 2 file(s) unread (a.txt, b.txt) (MET)")


def test_row2_an_absent_tool_prints_the_absent_marker_in_its_column():
    rows, unreadable = D.survey("ruff>=0.16.9\n", lambda name: None)
    lines = D.render(rows, unreadable, "req.txt")
    assert lines[1] == f"  {'ruff':<16} declared {'>=0.16.9':<14} found {'(absent)':<14} {D.ABSENT}  [req.txt]"


def test_row3_an_ignored_argument_list_is_echoed_with_single_spaces(capsys, monkeypatch):
    monkeypatch.setattr(D, "survey", lambda text, lookup=None: ([], []))
    D.main(["--a", "--b"])
    assert "  devfloors.py takes --runtime alone or no argument; ignored: --a --b\n" in capsys.readouterr().out


# ── ble_series.py row 4 ───────────────────────────────────────────────────────────────────────────


def test_row4_the_journal_is_asked_the_whole_question_in_this_order():
    seen = {}

    def run(argv, **kw):
        seen["argv"] = argv
        seen["kw"] = kw
        return types.SimpleNamespace(returncode=0, stdout="", stderr="")

    now = dt.datetime(2026, 12, 2, 12, 0, 0)
    out = BS.read_ble_series(2, now=now, run=run)
    assert seen["argv"] == [
        "journalctl",
        "-u",
        "tepna-capture",
        "--no-pager",
        "-o",
        "short-iso",
        "--grep",
        "since last line",
        "--since",
        "2026-12-02 10:00:00",
        "--until",
        "2026-12-02 12:00:00",
    ]
    assert seen["kw"] == {"capture_output": True, "text": True, "timeout": 60}
    assert out["window"] == {"hours": 2, "since": "2026-12-02T10:00:00", "until": "2026-12-02T12:00:00"}


# ── verity_sdk_config.py rows 5-9 ─────────────────────────────────────────────────────────────────


def test_row5_the_cost_lines_read_whole():
    w = VT.warn_about(_lines(BASE), yaml.safe_load)
    assert w == [
        "SDK mode disables ppi + hr on a Verity. Those streams go silently absent "
        "for the night. The fleet derives Verity HR from raw PPG, so this costs nothing it uses.",
        "Battery: 176 Hz measured 8.60 %/h against 4.74, i.e. ~11.6 h of runtime instead of 21.1. "
        "One night per charge instead of two, so charge the armband to full before the trial.",
        "The rate is fixed at PMD START, i.e. at connect, and SDK mode does not survive a power "
        f"cycle. So the daemon must restart for the trial to begin: {VT.RESTART}",
        "On the evidence alone the recommendation is 44-55 Hz: rMSSD, per-epoch HR error and PAT "
        "residIQR all read FLAT from 44 Hz up. 176 Hz is an operational call, not a technical result.",
    ]


def test_row5_gyro_and_mag_lines_read_whole():
    w = VT.warn_about(_lines(BASE.replace("[ppg, acc, ppi, hr]", "[gyro, mag]")), yaml.safe_load)
    assert w[0] == (
        "`gyro` is in `streams`: DEVICE-RATE-TRUTH §5 decides it off, and it is part of the 98.4 MB of a 254.4 MB night."
    )
    assert w[1].startswith("`mag` is in `streams`")


def test_row6_the_block_and_the_diff_keep_their_own_line_breaks():
    before = _lines(BASE)
    assert VT.show_block(before) == (
        "  - name: VERITY-01\n    address: <MAC>\n    streams: [ppg, acc, ppi, hr]\n    rates:\n      ppg: 55"
    )
    after, _ = VT.edit(before, 176)
    d = VT.diff_text(before, after)
    assert d.splitlines()[0] == "--- config.yaml"
    assert d.splitlines()[1] == "+++ config.yaml (trial)"
    assert "\n-      ppg: 55\n+      ppg: 176" in d
    assert "\n\n" not in d


def test_row7_zero_verity_blocks_refuses_with_its_message():
    with pytest.raises(VT.Refusal) as e:
        VT.find_verity(_lines("devices:\n  - name: H10-01\n"))
    assert str(e.value) == "no device block whose name contains 'Verity'"


def test_row8_two_verity_blocks_refuse_with_the_count():
    text = "devices:\n  - name: Verity A\n  - name: Verity B\n"
    with pytest.raises(VT.Refusal) as e:
        VT.find_verity(_lines(text))
    assert str(e.value) == "2 Verity device blocks — this edit touches exactly one"


def test_row9_an_uppercase_top_level_key_ends_the_devices_list():
    text = "devices:\n  - name: VERITY-01\nZone: x\n  - name: Verity-Late\n"
    assert VT.device_blocks(_lines(text)) == [(1, 2, "VERITY-01")]
    assert VT.find_verity(_lines(text)) == (1, 2, "VERITY-01")
