# Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""The auto-start record of a session that the loop saw first is still found after a restart.

The loop keys a live session on its own tick. The boot code asks with the journal stamp of the first
Therapy row. All stamps and journal rows here are made up.
"""

from __future__ import annotations

import capture
import cpap_live
import pytest

ONSET = 1_800_000_000_000.0
TICK = ONSET + 7_300.0  # the loop read the status 7.3 s after the detector wrote its row
SLACK = capture._AUTOSTART_KEY_SLACK_MS


def _journal(root, rows):
    (root / "SESSIONDETECT.csv").write_text("\n".join(f"{ms};i;i;;;i;f;True;{st};0;0;" for ms, st in rows) + "\n")


def _night(root, onset=ONSET):
    _journal(root, [(onset - 60_000, "Standby"), (onset, "Therapy"), (onset + 30_000, "Therapy")])


def _load(tmp_path, key, onset=ONSET, **kw):
    capture._cpap_autostart_save(str(tmp_path), key, **kw)
    return capture._cpap_autostart_load(str(tmp_path), onset)


def test_the_slack_is_the_one_the_watchdog_uses():
    assert SLACK == 120_000.0


def test_a_manual_stop_with_a_live_key_holds_after_a_restart(tmp_path):
    _night(tmp_path)
    live = cpap_live.note_manual_stop(cpap_live.observe_start(cpap_live.StartWatch(), True, TICK))
    assert live.began_at_ms == TICK != ONSET
    capture._cpap_autostart_save(str(tmp_path), live.began_at_ms, manual_stop=True, attempts=live.attempts)
    boot = capture._cpap_autostart_boot(str(tmp_path), ONSET + 90_000)
    assert boot.began_at_ms == ONSET
    assert boot.manual_stop_for == ONSET, "the stop names the onset that the watch holds"
    due, why = cpap_live.autostart_due(boot, ONSET + 90_000)
    assert due is False and why.startswith("the operator stopped this session by hand")


def test_the_attempt_count_with_a_live_key_holds_after_a_restart(tmp_path):
    _night(tmp_path)
    capture._cpap_autostart_save(str(tmp_path), TICK, manual_stop=False, attempts=5)
    boot = capture._cpap_autostart_boot(str(tmp_path), ONSET + 90_000)
    assert (boot.manual_stop_for, boot.attempts) == (None, 5)
    due, why = cpap_live.autostart_due(boot, ONSET + 90_000)
    assert due is False and why.startswith("5 failed start(s) for this session")


def test_a_live_record_with_no_stop_and_no_failure_lets_the_boot_start(tmp_path):
    _night(tmp_path)
    capture._cpap_autostart_save(str(tmp_path), TICK, manual_stop=False, attempts=0)
    boot = capture._cpap_autostart_boot(str(tmp_path), ONSET + 90_000)
    assert (boot.manual_stop_for, boot.attempts, boot.fired_for) == (None, 0, None)
    seen = cpap_live.observe_start(boot, True, ONSET + 90_000)
    assert cpap_live.autostart_due(seen, ONSET + 90_000)[0] is True


@pytest.mark.parametrize("before_ms", [1.0, 30_000.0, 60_000.0, 119_999.0, SLACK])
def test_a_record_of_an_earlier_run_does_not_match(tmp_path, before_ms):
    """A short run that the operator stopped, and a new run inside two minutes: the stop is not carried."""
    assert _load(tmp_path, ONSET - before_ms, manual_stop=True, attempts=4) == (None, 0)


def test_an_earlier_run_in_the_journal_does_not_stop_the_new_run(tmp_path):
    first = ONSET - 100_000
    _journal(tmp_path, [(first, "Therapy"), (first + 30_000, "Standby"), (ONSET, "Therapy")])
    capture._cpap_autostart_save(str(tmp_path), first + 5_000, manual_stop=True, attempts=3)
    boot = capture._cpap_autostart_boot(str(tmp_path), ONSET + 40_000)
    assert (boot.began_at_ms, boot.manual_stop_for, boot.attempts) == (ONSET, None, 0)


def test_a_record_with_the_exact_key_still_matches(tmp_path):
    assert _load(tmp_path, ONSET, manual_stop=True, attempts=2) == (ONSET, 2)
    assert _load(tmp_path, ONSET, manual_stop=False, attempts=2) == (None, 2)


def test_the_limit_of_the_slack_matches_and_one_millisecond_more_does_not(tmp_path):
    assert _load(tmp_path, ONSET + SLACK, manual_stop=True, attempts=1) == (ONSET, 1)
    assert _load(tmp_path, ONSET + SLACK + 1.0, manual_stop=True, attempts=1) == (None, 0)


def test_the_answer_names_the_onset_and_not_the_key_of_the_record(tmp_path):
    manual, attempts = _load(tmp_path, TICK, manual_stop=True, attempts=1)
    assert manual == ONSET and manual != TICK and attempts == 1


def test_a_record_of_the_night_before_does_not_match(tmp_path):
    assert _load(tmp_path, ONSET - 86_400_000.0, manual_stop=True, attempts=4) == (None, 0)
    assert _load(tmp_path, ONSET + 86_400_000.0, manual_stop=True, attempts=4) == (None, 0)
