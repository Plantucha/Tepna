# tepna-capture — tests/test_monitor_trends.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The Trends tab of the Nights view (`nTrHtml`), drawn from the file that the daily fold writes.

The page computes no figure: `tools/night-trends.mjs` decides each one. So these tests hold the half that a
person reads: a week without a night leaves a gap, a figure without a comparison says why, and each figure
wears the evidence badge that the file names. They run the SHIPPED functions, taken out of monitor.html."""

import json
import os
import re
import shutil
import subprocess
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from test_monitor_device_cards import MON, _extract  # noqa: E402


def _week(week, n, value, low=None, high=None):
    return {"week": week, "n": n, "value": value, "low": low, "high": high}


def _recent(**kw):
    base = {"nBefore": 28, "nAfter": 27, "before": 2.1, "after": 1.7, "p": 0.3, "moved": False}
    return {**base, "codeChanged": False, "reason": None, **kw}


AHI = {
    "key": "ahi",
    "label": "Breathing events",
    "unit": "/h",
    "source": "CPAP daily summary",
    "evidence": "measured",
    "nights": 12,
    "leftOut": {"under 4 h on record": 4},
    "first": "2026-11-02",
    "last": "2026-11-20",
    "weeks": [
        _week("2026-11-02", 7, 2.0, 1.0, 3.0),
        _week("2026-11-09", 0, None),
        _week("2026-11-16", 5, 4.0, 2.0, 8.0),
    ],
    "recent": _recent(),
}
RMSSD = {
    **AHI,
    "key": "rmssd",
    "label": "Heart-rate variability (rMSSD)",
    "unit": "ms",
    "evidence": "validated",
    "recent": _recent(before=33, after=40.7, p=0.002, moved=True, codeChanged=True),
}
SOLID = {
    **AHI,
    "key": "solid",
    "label": "Solid nights",
    "unit": "%",
    "evidence": "heuristic",
    "weeks": [_week("2026-11-02", 6, 83.33, 0, 100)],
    "recent": _recent(
        nBefore=0,
        nAfter=6,
        before=None,
        after=None,
        p=None,
        moved=None,
        reason="0 and 6 nights, and each side needs 10",
    ),
}


def _trends(figures, **cpap):
    return {"rules": {"minHours": 4}, "figures": figures, "cpap": {"days": 143, "reason": None, "changes": [], **cpap}}


def _html(trends, err=None):
    node = shutil.which("node")
    if node is None:
        pytest.skip("node is not installed — the browser-lane extraction cannot run here")
    src = open(MON, encoding="utf-8").read()
    const = [re.search(r"^const " + n + r" = .*$", src, re.M).group(0) for n in ("esc", "nTrFmt")]
    prog = "\n".join(const) + "\n" + _extract("nTrSay", "nTrChart", "nTrSettings", "nTrHtml")
    prog += f"\nprocess.stdout.write(nTrHtml({json.dumps(trends)}, {json.dumps(err)}));\n"
    r = subprocess.run([node, "-e", prog], capture_output=True, text=True, timeout=60, check=False)
    assert r.returncode == 0, r.stderr
    return r.stdout


def test_a_week_without_a_night_breaks_the_line_and_draws_no_point():
    h = _html(_trends([AHI]))
    path = re.search(r'class="ln" d="([^"]+)"', h).group(1)
    assert path.count("M") == 2 and "L" not in path
    assert h.count('class="pt"') == 2 and h.count('class="rng"') == 2
    assert "week of 2026-11-09: no night" in h
    assert "<td>2026-11-09</td><td>0</td><td>—</td>" in h


def test_two_weeks_in_a_row_join_and_the_scale_holds_the_lowest_and_the_highest_night():
    both = {**AHI, "weeks": [AHI["weeks"][0], AHI["weeks"][2]]}
    h = _html(_trends([both]))
    path = re.search(r'class="ln" d="([^"]+)"', h).group(1)
    assert path.count("M") == 1 and path.count("L") == 1
    assert ">0.0</text>" in h and ">8.0</text>" in h


def test_one_far_night_is_named_and_does_not_flatten_the_weeks():
    far = {**AHI, "weeks": [_week("2026-11-02", 7, 1.0, 0.0, 22.6), _week("2026-11-09", 7, 2.0, 1.0, 3.0)]}
    h = _html(_trends([far]))
    assert "The scale stops at 8.0 /h. The highest night reads 22.6 /h." in h
    assert ">8.0</text>" in h and "The scale stops" not in _html(_trends([AHI]))
    tops = [float(v) for v in re.findall(r'class="rng"[^>]* y2="([-\d.]+)"', h)]
    assert len(tops) == 2 and min(tops) >= 10, "a bar stays inside the chart"


def test_each_figure_wears_the_badge_that_the_file_names():
    h = _html(_trends([AHI, RMSSD, SOLID]))
    assert re.findall(r'class="ev ev-(\w+)"', h) == ["measured", "validated", "heuristic"]


def test_a_changed_figure_says_so_and_names_a_change_of_the_code():
    h = _html(_trends([AHI, RMSSD]))
    assert "No clear change. 2.1 /h before (28 nights), 1.7 /h now (27 nights)." in h
    assert "Changed. 33 ms before (28 nights), 41 ms now (27 nights). The analysis code changed too." in h


def test_a_figure_without_a_comparison_gives_its_reason_and_no_number():
    h = _html(_trends([SOLID]))
    assert "No comparison of the last 28 days against the 28 days before: 0 and 6 nights, and each side needs 10." in h
    assert '<div class="now">— <small></small></div>' in h
    assert 'class="rng"' not in h, "a share has no lowest night"


def test_the_nights_left_out_are_counted_by_reason():
    assert "Left out: 4 under 4 h on record." in _html(_trends([AHI]))


def test_a_cpap_that_kept_its_settings_says_there_is_nothing_to_compare():
    assert "No CPAP setting changed over the 143 days of the card" in _html(_trends([AHI]))
    assert "CPAP settings: no card." in _html(_trends([AHI], changes=None, days=None, reason="no card"))


def test_a_changed_setting_gives_each_figure_on_both_sides():
    change = {
        "date": "2026-11-10",
        "keys": ["pressMax"],
        "figures": {"ahi": _recent(moved=True), "solid": SOLID["recent"]},
    }
    h = _html(_trends([AHI, SOLID], changes=[change]))
    assert "2026-11-10 (pressMax): breathing events 2.1 /h before, 1.7 /h after, changed" in h
    assert "solid nights not compared, 0 and 6 nights, and each side needs 10" in h


def test_an_absent_file_is_said_and_a_pending_one_is_not_an_absence():
    assert "No trends to show: the daily fold has not written the trends yet." in _html(
        None, "the daily fold has not written the trends yet"
    )
    assert "reading the trends…" in _html(None)


def test_the_page_carries_the_tab_the_card_and_the_endpoint():
    src = open(MON, encoding="utf-8").read()
    for frag in (
        'data-ntab="trd"',
        'id="nightsTrends"',
        "fetch('/api/trends')",
        "if(NIGHTS_TAB==='trd'){ loadTrends(); loadTiming(); }",
    ):
        assert frag in src, frag
    assert src.count("data-nrows>") == 2, "both cards of the other two tabs hide behind the Trends tab"
