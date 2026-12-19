# SPDX-FileCopyrightText: 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""The not-worn power drop acts on a verdict of the CURRENT link, never on the clock of an older one.

Measured (board #17388): a Verity Sense came off the arm and went back on hours later. `_WORN_SINCE` was
then hours old, so each link ended 1 to 2 s after START with "not worn". The optical verdict needs a
window of PPG, so no link lived long enough to say anything else: 221 such links, and no wear row.

Simulated time moves only in the sleep hook. The old clock is far past the DEFAULT grace in every leg, so
no leg passes because a test shortened the grace."""

import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import capture  # noqa: E402
import test_capture_runners as T  # noqa: E402
from test_optical_worn import _PpgClient  # noqa: E402

_clean_stop = T._clean_stop

ADDR = "AA:BB:CC:DD:E0:1A"
NOW = 100_000.0
OLD = NOW - 6 * 3600.0  # the device came off six hours ago
DESK, DARK = -322929, -190
DROP = "save battery"


# ── the pure rule ───────────────────────────────────────────────────────────────────────────────────


def test_no_clock_stays_no_clock():
    assert capture.drop_clock(None, NOW, True) is None
    assert capture.drop_clock(None, NOW, False) is None


def test_a_link_that_has_not_judged_counts_from_its_own_start():
    assert capture.drop_clock(OLD, NOW, False) == NOW


def test_a_link_that_judged_not_worn_keeps_the_old_clock():
    assert capture.drop_clock(OLD, NOW, True) == OLD


def test_a_clock_younger_than_the_link_is_never_moved_back():
    assert capture.drop_clock(NOW + 5.0, NOW, False) == NOW + 5.0


@pytest.mark.parametrize(("age", "drops"), [(179.0, False), (180.0, True)])
def test_a_link_that_never_judges_still_ends_after_one_grace(age, drops):
    since = capture.drop_clock(OLD, NOW, False)
    assert capture.should_drop_not_worn(since, NOW + age, 180.0) is drops


# ── through the real runner ─────────────────────────────────────────────────────────────────────────


def _run(tmp_path, monkeypatch, clients, streams, polls=6):
    """Drive `run_polar` over one client per link, with a six-hour-old not-worn clock.

    Returns every `last_error` the runner published. The survivor in STATUS is not enough: the loop top
    clears it before the next connect."""
    T._polar_common(monkeypatch)
    assert capture._DROP_NOT_WORN_SEC == 180.0, "these legs judge the DEFAULT grace"
    monkeypatch.setitem(capture._WORN_SINCE, ADDR, OLD)
    capture.devcaps.reset()
    capture.devcaps.record(ADDR, "can_charge", True, source="test: a unit observed to charge")
    links = iter(clients)
    last = clients[-1]
    monkeypatch.setattr(capture, "_connect", lambda addr, *a, **k: T._fake_scan_ctx(next(links, last)))
    clock = T._stepping_clock(monkeypatch, NOW)
    T._stop_after(monkeypatch, polls, clock=clock, step=1.0)
    errs = T._published_errors(monkeypatch, "Dev")
    T._run(capture.run_polar(T._dev(address=ADDR, streams=streams), str(tmp_path)))
    return [e for e in errs if e]


def _drops(errs):
    return sum(DROP in e for e in errs)


def test_a_sense_that_has_not_judged_yet_keeps_its_link(tmp_path, monkeypatch):
    """The defect itself: a link seconds old, no PPG window yet, and a clock six hours old."""
    errs = _run(tmp_path, monkeypatch, [_PpgClient(DARK, frames=0)], ["ppg"])
    assert _drops(errs) == 0, errs
    assert capture._WORN_SINCE[ADDR] == OLD, "no verdict came, so the old clock is neither cleared nor moved"


def test_a_sense_worn_again_after_a_doff_keeps_its_link(tmp_path, monkeypatch):
    errs = _run(tmp_path, monkeypatch, [_PpgClient(DARK)], ["ppg"])
    assert _drops(errs) == 0, errs
    assert ADDR not in capture._WORN_SINCE, "the first verdict that is not `not worn` clears the clock"


def test_an_unworn_sense_still_drops_at_its_first_verdict(tmp_path, monkeypatch):
    errs = _run(tmp_path, monkeypatch, [_PpgClient(DESK)], ["ppg"])
    assert _drops(errs) >= 1, errs


def test_an_unworn_strap_drops_at_its_first_hr_frame(tmp_path, monkeypatch):
    """The short probe of a strap with a contact bit: 0x04 is contact supported and absent."""
    errs = _run(tmp_path, monkeypatch, [T.FakePolarClient(hr_frame=bytes([0x04, 0]))], ["ecg", "hr"])
    assert _drops(errs) >= 1, errs


def test_the_verdict_of_one_link_does_not_judge_the_next(tmp_path, monkeypatch):
    """Link 1 says not worn and drops. Link 2 says nothing, so only link 1 may drop."""
    clients = [_PpgClient(DESK), _PpgClient(DARK, frames=0)]
    errs = _run(tmp_path, monkeypatch, clients, ["ppg"], polls=8)
    assert _drops(errs) == 1, errs
