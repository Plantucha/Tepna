# tepna-capture — tests/test_monitor_series_axis.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The memory curve and the backoff curve never run back in the hour that a zone repeats.

Row `2026-12-26-two-journal-series-change-their-order-in-a-repeated-hour`. EXECUTES the shipped
`loadMem` and `loadBleRate` under node, on the output of the real readers for made-up lines, with a
canvas that records each call. The curve must move to the right at each point."""

import json
import os
import re
import shutil
import subprocess

import ble_series
import mem_series
import pytest

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MON = os.path.join(HERE, "monitor.html")
FOLD = [("02:10:00", "+02:00"), ("02:50:00", "+02:00"), ("02:20:00", "+01:00"), ("02:55:00", "+01:00")]
PLAIN = [("02:10:00", "+02:00"), ("02:20:00", "+02:00"), ("02:50:00", "+02:00"), ("02:55:00", "+02:00")]


def _js():
    src = open(MON, encoding="utf-8").read()
    span = re.search(r"^function seriesSpan\(segs\)\{.*?\n\}$", src, re.M | re.S)
    mem = re.search(r"^const MEM_KEYS = \[.*?^async function loadMem\(\)\{.*?\n\}$", src, re.M | re.S)
    ble = re.search(r"^const BLE_RATE_COLS = .*?^async function loadBleRate\(\)\{.*?\n\}$", src, re.M | re.S)
    assert span and mem and ble, "the series functions are gone or reshaped — this test is stale"
    return "\n".join(m.group(0) for m in (span, mem, ble))


STUB = """
const calls = [], dashed = [], texts = []; let dash = false;
const g = { setTransform(){}, clearRect(){}, beginPath(){}, stroke(){}, setLineDash(d){ dash = d.length > 0; },
  fillText(s, x){ texts.push([s, x]); },
  moveTo(x, y){ (dash ? dashed : calls).push(['M', x, y]); }, lineTo(x, y){ (dash ? dashed : calls).push(['L', x, y]); } };
const el = { clientWidth: 600, clientHeight: 180, getContext: () => g };
const $ = () => el, window = {}, document = {}, esc = s => s, bleBudgetPerHour = () => 20;
const getComputedStyle = () => ({ getPropertyValue: () => '' });
const api = async () => DATA;
"""


def _draw(fn, data):
    node = shutil.which("node")
    if node is None:
        pytest.skip("node is not installed — the page functions cannot run here")
    prog = (
        f"const DATA = {json.dumps(data)};\n{STUB}\n{_js()}\n"
        f"{fn}().then(() => console.log(JSON.stringify({{calls, dashed, texts, legend: el.innerHTML}})));"
    )
    r = subprocess.run([node, "-e", prog], capture_output=True, text=True, timeout=30)
    assert r.returncode == 0, r.stderr
    out = json.loads(r.stdout)
    # The five grid lines come first, two calls each. The curve of the first key is the next four.
    return [c[1] for c in out["calls"][10:14]], [t[0] for t in out["texts"] if ":" in t[0]], out


def _mem(stamps):
    return mem_series.series(
        f"2026-10-25T{t}{z} synthbox python[{pid[0] if pid else 7}]: x INFO mem: VmRSS {90000 + i} kB RssAnon 80000 kB"
        for i, (t, z, *pid) in enumerate(stamps)
    )


def _ble(stamps):
    return ble_series.series(
        f"2026-10-25T{t}{z} synthbox python[{pid[0] if pid else 7}]: x {ble_series.BLE_NEEDLE}backoff rate H10 {i}.0/h over 60 min"
        for i, (t, z, *pid) in enumerate(stamps)
    )


@pytest.mark.parametrize(("fn", "make"), [("loadMem", _mem), ("loadBleRate", _ble)])
def test_PLANT_the_curve_moves_to_the_right_through_the_repeated_hour(fn, make):
    xs, labels, _ = _draw(fn, make(FOLD))
    assert len(xs) == 4 and xs == sorted(set(xs)), xs
    assert xs[0] == 44 and xs[3] == 592, "the first and the last point stand on the two ends"
    assert (xs[1] - xs[0]) / (xs[3] - xs[0]) == pytest.approx(40 / 105)
    assert labels == ["02:10 +02:00", "02:55 +01:00"]


@pytest.mark.parametrize(("fn", "make"), [("loadMem", _mem), ("loadBleRate", _ble)])
def test_a_night_with_one_zone_has_the_civil_time_on_the_axis(fn, make):
    xs, labels, _ = _draw(fn, make(PLAIN))
    assert [(x - 44) / 548 for x in xs] == pytest.approx([0, 10 / 45, 40 / 45, 1])
    assert labels == ["02:10", "02:55"]


@pytest.mark.parametrize(("fn", "make"), [("loadMem", _mem), ("loadBleRate", _ble)])
def test_PLANT_the_last_point_is_the_last_in_time_and_not_the_largest_civil_time(fn, make):
    """The series ends at 02:20 +01:00, after 02:50 +02:00. An end taken from `tMs` puts it off the canvas."""
    xs, labels, _ = _draw(fn, make(FOLD[:3]))
    assert [(x - 44) / 548 for x in xs[:3]] == pytest.approx([0, 40 / 70, 1])
    assert labels == ["02:10 +02:00", "02:20 +01:00"]


@pytest.mark.parametrize(("fn", "make"), [("loadMem", _mem), ("loadBleRate", _ble)])
def test_PLANT_the_restart_line_stands_at_the_first_point_of_the_new_process(fn, make):
    xs, _, out = _draw(fn, make([(*FOLD[0], 7), (*FOLD[1], 7), (*FOLD[2], 8), (*FOLD[3], 8)]))
    start, end = out["dashed"][:2]
    assert start[1] == end[1] == xs[2] == pytest.approx(44 + 548 * 70 / 105)


@pytest.mark.parametrize(("fn", "make"), [("loadMem", _mem), ("loadBleRate", _ble)])
def test_one_point_stands_at_the_start_of_the_axis(fn, make):
    """One point has no span. Without the floor of 60 s its x is not a number."""
    xs, labels, _ = _draw(fn, make(FOLD[:1]))
    assert xs[0] == 44
    assert labels == ["02:10", "02:10"]
