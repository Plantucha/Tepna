# tepna-capture — tests/test_device_address_form.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""One device address has one form. The runner of a device is found by its address, so two spellings of one
address gave two runners on one link."""

import logging

import pytest
import yaml

import capture
import writers
from tests.test_capture_runners import _main_with_cfg
from tests.test_webmon_api import _mk, _serve

UP, LOW = "AA:BB:CC:DD:E0:1F", "aa:bb:cc:dd:e0:1f"
H10 = {"name": "H10", "vendor": "Polar", "model": "H10", "device_id": "MADEUP", "streams": ["ecg"]}


@pytest.mark.parametrize("a", [UP, LOW, "Aa:bB:cc:DD:e0:1f"])
def test_each_spelling_of_an_address_gets_one_form(a):
    assert writers.canonical_address(a) == UP


@pytest.mark.parametrize("a", [None, 7, "", "nas.lan", LOW + "\n", " " + LOW, LOW[:-1], LOW + ":00", ["x"]])
def test_a_value_that_is_no_address_comes_back_as_it_is(a):
    """The caller refuses it. A repair here would hide it."""
    assert writers.canonical_address(a) is a


def test_the_config_gets_one_form_and_a_doubled_address_is_named():
    cfg = {
        "devices": [
            {"name": "one", "address": LOW},
            {"name": "two", "address": UP},
            {"name": "three", "address": "aa:bb:cc:dd:e0:24"},
            {"name": "none"},
            {"name": "null", "address": None},
            "not a device",
            {"name": "four", "address": LOW},
        ]
    }
    assert writers.canonical_devices(cfg) == [UP]
    got = [d.get("address") for d in cfg["devices"] if isinstance(d, dict)]
    assert got == [UP, UP, "AA:BB:CC:DD:E0:24", None, None, UP]
    assert "address" not in cfg["devices"][3]


@pytest.mark.parametrize("bad", ["", 7, ["AA"]])
def test_two_entries_with_no_usable_address_are_not_a_doubled_device(bad):
    cfg = {"devices": [{"address": bad}, {"address": bad}]}
    assert writers.canonical_devices(cfg) == []
    assert cfg == {"devices": [{"address": bad}, {"address": bad}]}


@pytest.mark.parametrize("cfg", [{}, {"devices": None}, {"devices": []}])
def test_a_config_with_no_device_is_fine(cfg):
    assert writers.canonical_devices(cfg) == []


def test_a_remember_in_another_spelling_finds_the_device(tmp_path):
    spawned = []
    app, cfg, _st, path, _bus = _mk(tmp_path, devices=[{**H10, "address": UP}], spawn_device=spawned.append)

    async def go(c):
        r = await c.post("/api/remember", json={**H10, "address": LOW, "streams": ["ecg", "acc"]})
        return r.status, await r.json()

    status, body = _serve(app, go)
    assert (status, body["remembered"]) == (200, 1)
    assert [d["address"] for d in cfg["devices"]] == [UP] == [d["address"] for d in spawned]
    assert [d["address"] for d in yaml.safe_load(open(path, encoding="utf-8"))["devices"]] == [UP]


def test_a_forget_in_another_spelling_drops_the_device_and_its_runner(tmp_path, monkeypatch):
    import webmon

    async def forget(address, _adapter):
        return {"ok": True, "address": address}

    monkeypatch.setattr(webmon.bonding, "forget", forget)
    stopped = []
    app, cfg, *_ = _mk(tmp_path, devices=[{**H10, "address": UP}], forget_device=stopped.append)

    async def go(c):
        r = await c.post("/api/forget", json={"address": LOW})
        return r.status, await r.json()

    assert _serve(app, go) == (200, {"ok": True, "address": UP})
    assert cfg["devices"] == [] and stopped == [UP]


def test_a_bad_address_is_still_refused(tmp_path):
    app, cfg, *_ = _mk(tmp_path, devices=[])

    async def go(c):
        return (await c.post("/api/remember", json={**H10, "address": LOW + "\n"})).status

    assert _serve(app, go) == 400 and cfg["devices"] == []


@pytest.mark.sets_capture_events
def test_the_daemon_starts_with_one_form_and_names_a_doubled_address(tmp_path, monkeypatch, caplog):
    devices = [{**H10, "address": LOW}, {**H10, "name": "H10 again", "address": UP}]
    cfg = {"root": str(tmp_path), "web": {"enabled": False}, "devices": devices}
    with caplog.at_level(logging.WARNING, logger=capture.log.name):
        _main_with_cfg(tmp_path, monkeypatch, cfg)
    assert [d["address"] for d in capture._CFG["devices"]] == [UP, UP]
    said = [r.getMessage() for r in caplog.records if "more than one device entry" in r.getMessage()]
    assert said == [f"config: more than one device entry names {UP}; only the last one records"]
