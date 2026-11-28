# tepna-capture — tests/test_monitor_ring_clock_pill.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The ring's clock pill names a refuted push by its measured offset, not as "unconfirmed".

The ring loses 2-3 s across a BLE drop. Before this, a read that refuted the push and a push not yet
read both showed "clock unconfirmed", for 9.3 h on 2026-11-25. `clockStatus` runs in node over the
page's own source, so the test reads what ships.
"""

import json
import shutil
import subprocess

import pytest
from _monitor_chips import _body, _monitor_src  # noqa: E402


def _pills(devs):
    node = shutil.which("node")
    if node is None:
        pytest.skip("node is not installed — the browser-lane extraction cannot run here")
    js = (
        "function clockStatus(dev)"
        + _body(_monitor_src(), "clockStatus")
        + "\nconsole.log(JSON.stringify("
        + json.dumps(devs)
        + ".map(clockStatus)));"
    )
    r = subprocess.run([node, "-e", js], capture_output=True, text=True, timeout=30)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


def test_the_ring_pill_tells_a_refuted_push_from_one_not_yet_read():
    push = "2026-11-27T23:43:12"
    refuted, waiting, stale, confirmed, never = _pills(
        [
            {
                "connected": True,
                "ring_rtc_push": push,
                "ring_rtc_read": "2026-11-27T23:52:16",
                "ring_rtc_offset_s": -2.6,
            },
            {"connected": True, "ring_rtc_push": push, "ring_rtc_read": None, "ring_rtc_offset_s": None},
            {
                "connected": True,
                "ring_rtc_push": push,
                "ring_rtc_read": "2026-11-27T23:42:16",
                "ring_rtc_offset_s": -2.6,
            },
            {"connected": True, "ring_rtc_push": push, "clock_synced": "2026-11-27T23:52:16"},
            {"connected": True},
        ]
    )
    assert refuted == {"cls": "warn", "txt": "clock -2.6 s"}
    assert waiting == {"cls": "warn", "txt": "clock unconfirmed"}
    assert stale == {"cls": "warn", "txt": "clock unconfirmed"}, "a read from BEFORE the push judges nothing"
    assert confirmed == {"cls": "ok", "txt": "clock set"}
    assert never is None
