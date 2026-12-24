# tepna-capture — tests/test_webmon_settings_post_copy.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""`POST /api/settings` applies a request to a COPY of the configuration.

The endpoint wrote each good key into the live `cfg` before it read the next key. A request that was
refused at a later key, or whose write failed, thus left its first keys in memory and not in the file.
The next request with the same body then compared against memory, reported `changed: []` and wrote
nothing, and a later unrelated request wrote the refused key to the file with no name in its answer.

Now the checks run on a copy, the copy goes to the file, and the live objects get the values in place
only after a good write. Running tasks hold `cfg` and its device entries by reference, so the objects
must stay the same objects.

The last part holds the ten keys that the daemon reads one time, before the loop of their task. They
said `needs_restart: False`, so the page offered no restart button for a value that was not live.
"""

import copy
import os
import sys
import tempfile

import pytest
import yaml

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import settings_schema  # noqa: E402
from tests.test_webmon_api import H10, _mk, _serve  # noqa: E402

ADDR = H10["address"]


def _posts(app, *payloads, between=None):
    """Send each payload in turn to ONE running server. `between(i)` runs after answer `i`."""

    async def go(c):
        out = []
        for i, payload in enumerate(payloads):
            r = await c.post("/api/settings", json=payload)
            out.append((r.status, await r.json()))
            if between:
                between(i)
        return out

    return _serve(app, go)


def _file(cfg_path):
    with open(cfg_path) as fh:
        return yaml.safe_load(fh)


# ── a refused request ───────────────────────────────────────────────────────────────────────────────
def test_a_refused_request_leaves_the_live_configuration_as_it_was(tmp_path):
    app, cfg, _st, cfg_path, _bus = _mk(tmp_path)
    before = copy.deepcopy(cfg)
    [(status, body)] = _posts(app, {"settings": {"watchdog.enabled": False, "watchdog.interval_sec": 1}})
    assert status == 400 and "watchdog.interval_sec" in body["error"]
    assert cfg == before
    assert not os.path.exists(cfg_path)


def test_the_good_key_of_a_refused_request_is_changed_and_written_when_it_comes_again_alone(tmp_path):
    app, cfg, _st, cfg_path, _bus = _mk(tmp_path)
    (first, _), (second, body) = _posts(
        app,
        {"settings": {"watchdog.enabled": False, "watchdog.interval_sec": 1}},
        {"settings": {"watchdog.enabled": False}},
    )
    assert (first, second) == (400, 200)
    assert body["changed"] == ["watchdog.enabled"]
    assert _file(cfg_path)["watchdog"] == {"enabled": False}
    assert cfg["watchdog"] == {"enabled": False}


def test_a_later_request_does_not_write_the_key_that_was_refused_before(tmp_path):
    app, cfg, _st, cfg_path, _bus = _mk(tmp_path)
    (first, _), (second, body) = _posts(
        app,
        {"settings": {"watchdog.enabled": False, "watchdog.interval_sec": 1}},
        {"settings": {"link.rssi_interval_sec": 40}},
    )
    assert (first, second) == (400, 200)
    assert body["changed"] == ["link.rssi_interval_sec"]
    assert "watchdog" not in _file(cfg_path)
    assert "watchdog" not in cfg


def test_a_refused_request_does_not_keep_the_capabilities_that_it_saw(tmp_path):
    """The streams part is good and it reads the capabilities from the status. The rates part is then
    refused, so neither `pmd_supported_seen` nor `pmd_options_seen` may stay in the live entry."""
    app, cfg, _st, cfg_path, _bus = _mk(
        tmp_path, status={"H10": {"pmd_supported": ["ecg", "acc"], "pmd_options": {"acc": [25, 50, 200]}}}
    )
    before = copy.deepcopy(cfg["devices"][0])
    [(status, body)] = _posts(app, {"streams": {ADDR: ["ecg", "acc"]}, "rates": {ADDR: {"acc": 77}}})
    assert status == 400 and "77 Hz not offered" in body["error"]
    dev = cfg["devices"][0]
    assert "pmd_supported_seen" not in dev and "pmd_options_seen" not in dev
    assert dev == before
    assert not os.path.exists(cfg_path)


# ── a failed write ──────────────────────────────────────────────────────────────────────────────────
def test_a_retry_after_a_failed_write_names_the_key_again_and_writes_it(tmp_path, monkeypatch):
    app, cfg, _st, cfg_path, _bus = _mk(tmp_path)
    before = copy.deepcopy(cfg)
    real = tempfile.mkstemp
    seen = []

    def full_disk(*a, **k):
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(tempfile, "mkstemp", full_disk)

    def between(i):
        if i == 0:
            seen.append(copy.deepcopy(cfg))
            monkeypatch.setattr(tempfile, "mkstemp", real)  # the disk is good again

    payload = {"settings": {"watchdog.enabled": False}}
    (first, body1), (second, body2) = _posts(app, payload, payload, between=between)
    assert first == 500 and body1["error"] == "config write failed (disk?)"
    assert seen == [before], "a failed write must leave the live configuration as it was"
    assert second == 200 and body2["changed"] == ["watchdog.enabled"]
    assert _file(cfg_path)["watchdog"] == {"enabled": False}
    assert cfg["watchdog"] == {"enabled": False}


# ── a good request changes the live objects in place ────────────────────────────────────────────────
def test_a_good_request_keeps_each_live_object_and_gives_it_the_new_values(tmp_path):
    """A task that holds `cfg`, a nested section or a device entry must see the new values."""
    app, cfg, _st, cfg_path, _bus = _mk(
        tmp_path, status={"H10": {"pmd_supported": ["ecg", "acc"], "pmd_options": {"acc": [25, 50, 200]}}}
    )
    cfg["watchdog"] = {"interval_sec": 60}
    held_dev, held_section, held_devices = cfg["devices"][0], cfg["watchdog"], cfg["devices"]
    [(status, body)] = _posts(
        app,
        {
            "settings": {"watchdog.interval_sec": 90, "link.rssi_enabled": False},
            "streams": {ADDR: ["ecg", "acc"]},
            "rates": {ADDR: {"acc": 200}},
        },
    )
    assert status == 200
    assert body["changed"] == ["watchdog.interval_sec", "link.rssi_enabled", "H10.streams", "H10.rates"]
    assert cfg["devices"] is held_devices and cfg["devices"][0] is held_dev and cfg["watchdog"] is held_section
    assert held_section == {"interval_sec": 90}
    assert held_dev["streams"] == ["ecg", "acc"] and held_dev["rates"] == {"acc": 200}
    assert held_dev["pmd_supported_seen"] == ["ecg", "acc"]
    assert held_dev["pmd_options_seen"] == {"acc": [25, 50, 200]}
    assert cfg["link"] == {"rssi_enabled": False}
    assert _file(cfg_path) == cfg


def test_a_request_that_changes_nothing_writes_nothing_and_changes_nothing(tmp_path):
    app, cfg, _st, cfg_path, _bus = _mk(tmp_path, status={"H10": {"pmd_supported": list(H10["streams"])}})
    before = copy.deepcopy(cfg)
    [(status, body)] = _posts(app, {"streams": {ADDR: list(H10["streams"])}})
    assert status == 200 and body["changed"] == []
    assert cfg == before
    assert not os.path.exists(cfg_path)


# ── the keys that a task reads one time ─────────────────────────────────────────────────────────────
READ_ONCE = [
    "watchdog.enabled",
    "watchdog.interval_sec",
    "watchdog.grace_checks",
    "watchdog.max_adapter_cycles",
    "link.rssi_enabled",
    "link.rssi_interval_sec",
    "link.rssi_retry_sec",
    "time.auto_sync_devices",
    "time.drift_check_sec",
    "time.resync_jump_sec",
]


@pytest.mark.parametrize("key", READ_ONCE)
def test_a_key_that_its_task_reads_one_time_says_that_it_needs_a_restart(key):
    assert settings_schema.SETTINGS[key][3] is True
    row = next(r for r in settings_schema.describe({}) if r["key"] == key)
    assert row["needs_restart"] is True


def test_the_answer_reads_the_restart_field_of_the_changed_key_and_no_other(tmp_path, monkeypatch):
    """Each key in the table needs a restart now, so the table cannot show the other answer. A key
    that is made up as live in a copy of the table gives `restart_needed: False`; a second key from
    the real table in the same request gives `True`."""
    row = list(settings_schema.SETTINGS["watchdog.interval_sec"])
    row[3] = False
    monkeypatch.setitem(
        settings_schema.SETTINGS, "watchdog.interval_sec", type(settings_schema.SETTINGS["watchdog.interval_sec"])(row)
    )
    app, cfg, _st, _cfg_path, _bus = _mk(tmp_path)
    (s1, b1), (s2, b2) = _posts(
        app,
        {"settings": {"watchdog.interval_sec": 90}},
        {
            "settings": {
                "watchdog.interval_sec": 91,
                "watchdog.enabled": not cfg.get("watchdog", {}).get("enabled", True),
            }
        },
    )
    assert (s1, b1["changed"], b1["restart_needed"]) == (200, ["watchdog.interval_sec"], False)
    assert s2 == 200 and sorted(b2["changed"]) == ["watchdog.enabled", "watchdog.interval_sec"]
    assert b2["restart_needed"] is True
