# tepna-capture — tests/test_monitor_storage_total.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""THE STORAGE TOTAL OF THE SETTINGS PAGE — taken from the shipped page and run for real.

A device that nobody measured has no byte rate. The total counted its streams as 0 bytes and named none
of them, so a night with a Muse read as a small night."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from test_monitor_device_cards import _extract  # noqa: E402

DEVICES = [
    {"address": "A", "bps_ref": {"ecg": [7800, 130]}},
    {"address": "M", "bps_ref": {}},
]


def _total(checked: "list[tuple[str, str]]") -> "tuple[str, dict]":
    """`(the total line, {addr|stream: cell text})` with exactly these streams ticked."""
    node = shutil.which("node")
    if node is None:
        pytest.skip("node is not installed — the page function cannot run here")
    boxes = [("A", "ecg"), ("M", "eeg"), ("M", "acc")]
    prog = (
        "const SETTINGS = " + json.dumps({"devices": DEVICES}) + ";\n"
        "const boxes = " + json.dumps([[a, s, (a, s) in checked] for a, s in boxes]) + ";\n"
        "const cells = {}, total = {};\n"
        "const document = {\n"
        " querySelectorAll: () => boxes.map(([addr, stream, checked]) => ({ checked, dataset: { addr, stream } })),\n"
        ' querySelector: (q) => { const m = /data-mb="([^"]+)"/.exec(q); return m ? (cells[m[1]] ??= {}) : null; },\n'
        "};\n"
        "const $ = () => total;\n"
        + "\n".join(_extract(n) for n in ("mbNight", "selectedRate", "bpsFor", "updateSetTotal"))
        + "\nupdateSetTotal();\n"
        "console.log(JSON.stringify([total.textContent, Object.fromEntries(Object.entries(cells).map(([k, v]) => [k, v.textContent]))]));\n"
    )
    r = subprocess.run([node, "-"], input=prog, capture_output=True, text=True, timeout=30)
    assert r.returncode == 0, r.stderr
    line, cells = json.loads(r.stdout)
    return line, cells


def test_a_measured_stream_gives_the_plain_total():
    line, cells = _total([("A", "ecg")])
    assert line == "selected: ~253 MB per 9 h night (7.6 kB/s)"
    assert cells == {"A|ecg": "~253 MB/night", "M|eeg": "", "M|acc": ""}


def test_a_selected_stream_with_no_measured_cost_is_named_beside_the_total():
    line, _ = _total([("A", "ecg"), ("M", "eeg")])
    assert line == "selected: ~253 MB per 9 h night (7.6 kB/s) + 1 stream with no measured cost"
    line, _ = _total([("A", "ecg"), ("M", "eeg"), ("M", "acc")])
    assert line.endswith(" + 2 streams with no measured cost")
