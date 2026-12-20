# tepna-capture — tests/test_monitor_timing.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The timing card of the Trends tab (`nTmHtml`), drawn from the file that the daily fold writes.

`tools/timing-disruptors.mjs` decides each figure and each step of the scales. So these tests hold the half
that a person reads: the answer in words, a kind without a figure, the control in its own row, and an empty
place where a strip has no data. They run the SHIPPED functions, taken out of monitor.html."""

import json
import os
import re
import shutil
import subprocess
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from test_monitor_device_cards import MON, _extract  # noqa: E402


def _kind(key, label, **kw):
    base = {"key": key, "label": label, "control": False, "nights": 2, "events": 100, "nearLate": 50}
    return {**base, "chance": 48.6, "lift": 1.03, "p": 0.4, "extraShare": 0.0004, "standsOut": False, **kw}


HOLD = _kind("hold", "The live CPAP stream holds", nearLate=116, lift=2.43, p=0.001, extraShare=0.0235, standsOut=True)
QUIET = _kind("page", "An open page asks", nearLate=40, lift=0.82, extraShare=-0.002)
CONTROL = _kind("control", "The memory line", control=True)
NONE = _kind("start", "The program starts", events=0, nearLate=0, chance=None, lift=None, p=None)
NONE = {**NONE, "extraShare": None, "standsOut": None, "reason": "none while a sensor sent data"}


def _timing(kinds, **kw):
    return {
        "verdict": {"status": "SHORTFALL", "reason": "1 of 4 kinds of work have too few events to judge"},
        "rules": {
            "lateShare": 0.01,
            "beforeS": 2,
            "afterS": 5,
            "turns": 1000,
            "minEvents": 30,
            "minLift": 1.5,
            "weakShare": 0.1,
        },
        "liveSeconds": 72000,
        "lateSeconds": 5000,
        "kinds": kinds,
        "binSeconds": 300,
        "evidence": "experimental",
        "pairs": [],
        "lanes": [{"dev": "h10", "name": "Chest strap", "unit": "ms", "steps": [100, 200, 300, 400]}],
        "hours": [21, 30],
        "rows": [
            {"night": "2026-01-05", "lanes": {"h10": [[22, 90], [22.083, 450], [26.5, 200]]}},
            {"night": "2026-01-06", "lanes": {"h10": []}},
        ],
        "nights": [{"night": "2026-01-05"}, {"night": "2026-01-06"}],
        **kw,
    }


def _html(timing, err=None):
    node = shutil.which("node")
    if node is None:
        pytest.skip("node is not installed — the browser-lane extraction cannot run here")
    src = open(MON, encoding="utf-8").read()
    prog = re.search(r"^const esc = .*$", src, re.M).group(0) + "\n"
    prog += _extract("nTmAnswer", "nTmSay", "nTmStrip", "nTmPairs", "nTmHtml")
    prog += f"\nprocess.stdout.write(nTmHtml({json.dumps(timing)}, {json.dumps(err)}));\n"
    r = subprocess.run([node, "-e", prog], capture_output=True, text=True, timeout=60, check=False)
    assert r.returncode == 0, r.stderr
    return r.stdout


def _rows(html):
    return [re.sub(r"<[^>]+>", "|", r) for r in re.findall(r"<tr class=.*?</tr>", html)]


def test_the_answer_of_each_kind_is_in_words_beside_its_name():
    hold, quiet, control, none = _rows(_html(_timing([NONE, CONTROL, QUIET, HOLD])))
    assert "The live CPAP stream holds" in hold and "Stands out, 2.4 times chance" in hold and "|2.4 %|" in hold
    assert "Does not stand out, 0.8 times chance" in quiet and "|none|" in quiet
    assert "The memory line (the control)" in control
    assert "Not judged: none while a sensor sent data" in none and none.count("|—|") == 3


def test_the_first_sentence_names_the_largest_share_and_its_population():
    h = _html(_timing([HOLD, QUIET]))
    assert "1 row of the table stands out." in h
    assert "2.4 % of the late seconds (the live CPAP stream holds)." in h
    assert "2 night folders and 20 h with sensor data" in h
    assert "Nothing stands out beside the late packets." in _html(_timing([QUIET]))


@pytest.mark.parametrize("status", ["NOT_RUN", "UNKNOWN"])
def test_a_table_that_cannot_answer_gives_the_reason_of_its_verdict(status):
    h = _html(_timing([HOLD], verdict={"status": status, "reason": "the control line stands out too"}))
    assert "No answer: the control line stands out too." in h and "stands out." not in h


def test_a_strip_gives_each_place_its_step_and_leaves_an_empty_place_empty():
    h = _html(_timing([HOLD]))
    drawn = {k: len(re.findall("M", d)) for k, d in re.findall(r'<path class="(l\d)" d="([^"]+)"', h)}
    assert drawn == {"l0": 1, "l2": 1, "l4": 1}, "90, 200 and 450 ms against steps at 100, 200, 300 and 400"
    assert "2026-01-05: slowest place 450 ms at 22:05, 3 places of 5 min" in h
    assert "2026-01-06: no data" in h
    assert "under 100 ms" in h and "400 ms or more" in h
    assert re.findall(r'text-anchor="middle">(\d\d)<', h) == ["21", "00", "03", "06"]


def test_a_signal_strip_gets_stronger_as_the_reading_gets_lower():
    lane = {"dev": "signal-h10", "name": "Strap: the signal", "unit": "dBm", "low": True, "steps": [-40, -50, -60, -70]}
    rows = [{"night": "2026-01-05", "lanes": {"signal-h10": [[22, -39], [23, -75], [24, -55], [25, -75]]}}]
    h = _html(_timing([HOLD], lanes=[lane], rows=rows))
    drawn = {k: len(re.findall("M", d)) for k, d in re.findall(r'<path class="(l\d)" d="([^"]+)"', h)}
    assert drawn == {"l0": 1, "l2": 1, "l4": 2}
    assert "2026-01-05: weakest place -75 dBm at 23:00, 4 places of 5 min" in h
    assert "above -40 dBm" in h and "-50 to -60" in h and "-70 dBm or less" in h


def test_the_pair_of_signal_and_delay_is_in_words_and_a_pair_without_a_figure_says_why():
    linked = {"name": "Chest strap", "minutes": 900, "r": -0.426, "chance": [-0.05, 0.11], "together": True}
    loose = {"name": "Armband", "minutes": 800, "r": 0.04, "chance": [-0.06, 0.1], "together": False}
    none = {"name": "Ring", "minutes": 12, "r": None, "chance": None, "together": None}
    none["reason"] = "12 minute(s) with a signal and packets, and 300 are the minimum"
    a, b, c = _rows(_html(_timing([], pairs=[linked, loose, none])))
    assert "A weaker signal goes with more delay" in a and "|−0.43|" in a and "|−0.05 to 0.11|" in a
    assert "No clear link" in b and "|0.04|" in b
    assert "Not judged: 12 minute(s)" in c and c.count("|—|") == 2


def test_an_absent_file_is_said_and_a_pending_one_is_not_an_absence():
    why = "the daily fold has not written the timing yet"
    assert f"Nothing to show: {why}." in _html(None, why)
    assert "reading the timing…" in _html(None)


def test_the_page_carries_the_card_and_the_endpoint():
    src = open(MON, encoding="utf-8").read()
    for frag in ('id="nightsTiming"', "fetch('/api/timing')", "loadTiming()", "$('#nightsTiming').hidden=!trd;"):
        assert frag in src, frag
