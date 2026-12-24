# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Michal Planicka
"""The callers of the CPAP card walk (read 42, unit 2): the route guard, the teardown, the manual pull,
the nights that the card does not hold, and a device table that was not read. Made-up input only."""

import os
import sys

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import cpap_harvest as ch  # noqa: E402
from test_cpap_harvest_walk import _dir, _foot, _row, _serve  # noqa: E402
from test_webmon_cpap_pull import CFG, _app, _post, _stub  # noqa: E402


class _P:
    def __init__(self, returncode, stdout):
        self.returncode, self.stdout = returncode, stdout


# ── F4: the route probe ─────────────────────────────────────────────────────────────────────────────
def test_a_probe_that_raises_is_not_read_and_is_not_no_route(monkeypatch):
    def boom(*a, **k):
        raise OSError("no ip(8)")

    monkeypatch.setattr(ch.subprocess, "run", boom)
    got = ch.default_route_dev()
    assert got is ch.ROUTE_UNREAD
    assert got is not None and not isinstance(got, str)


def test_a_probe_that_exits_non_zero_is_not_read_whatever_it_printed(monkeypatch):
    monkeypatch.setattr(ch.subprocess, "run", lambda *a, **k: _P(1, "default via 192.0.2.1 dev eno1\n"))
    assert ch.default_route_dev() is ch.ROUTE_UNREAD
    monkeypatch.setattr(ch.subprocess, "run", lambda *a, **k: _P(2, ""))
    assert ch.default_route_dev() is ch.ROUTE_UNREAD


def test_a_probe_that_exits_zero_with_no_route_is_none(monkeypatch):
    monkeypatch.setattr(ch.subprocess, "run", lambda *a, **k: _P(0, ""))
    assert ch.default_route_dev() is None
    monkeypatch.setattr(ch.subprocess, "run", lambda *a, **k: _P(0, None))
    assert ch.default_route_dev() is None


def test_the_unread_marker_names_itself():
    assert repr(ch.ROUTE_UNREAD) == "<default route not read>"


# ── F4, F5: wifi_up ─────────────────────────────────────────────────────────────────────────────────
def _link(monkeypatch, after, ups=None, downs=None):
    """An nmcli box whose association succeeds. `after` is the route read after the association."""
    monkeypatch.setattr(ch, "backend", lambda: "nmcli")
    monkeypatch.setattr(ch, "harden_profile", lambda p: ups.append(("harden", p)) if ups is not None else True)
    monkeypatch.setattr(ch, "_nmcli", lambda a, t: (ups.append(("nmcli", a)) if ups is not None else None, True)[1])
    monkeypatch.setattr(ch, "default_route_dev", lambda: after)
    monkeypatch.setattr(
        ch,
        "wifi_down",
        lambda p, timeout=30.0, iface=None, root=None: (
            downs.append({"profile": p, "iface": iface, "root": root}),
            True,
        )[1],
    )


def test_a_route_not_read_before_refuses_and_associates_nothing(monkeypatch):
    ups, downs = [], []
    _link(monkeypatch, "eno1", ups, downs)
    assert ch.wifi_up("ezshare", guard_dev=ch.ROUTE_UNREAD, iface="wlan9") is False
    assert ups == [], "no association is made under a guard that was not read"
    assert downs == [], "nothing came up, so nothing is torn down"


def test_no_route_before_and_a_route_on_a_different_interface_after_keeps_the_link(monkeypatch):
    downs = []
    _link(monkeypatch, "eno1", downs=downs)
    assert ch.wifi_up("ezshare", guard_dev=None, iface="wlan9") is True
    assert downs == []


def test_no_route_before_and_no_route_after_keeps_the_link(monkeypatch):
    downs = []
    _link(monkeypatch, None, downs=downs)
    assert ch.wifi_up("ezshare", guard_dev=None, iface="wlan9") is True
    assert downs == []


def test_no_route_before_and_the_card_interface_holds_it_after_tears_down(monkeypatch):
    downs = []
    _link(monkeypatch, "wlan9", downs=downs)
    assert ch.wifi_up("ezshare", guard_dev=None, iface="wlan9", root="/made/up/root") is False
    assert downs == [{"profile": "ezshare", "iface": "wlan9", "root": "/made/up/root"}]


def test_no_route_before_and_a_route_not_read_after_tears_down(monkeypatch):
    downs = []
    _link(monkeypatch, ch.ROUTE_UNREAD, downs=downs)
    assert ch.wifi_up("ezshare", guard_dev=None, iface="wlan9") is False
    assert [d["iface"] for d in downs] == ["wlan9"]


def test_a_route_before_and_a_route_not_read_after_tears_down(monkeypatch):
    downs = []
    _link(monkeypatch, ch.ROUTE_UNREAD, downs=downs)
    assert ch.wifi_up("ezshare", guard_dev="eno1", iface="wlan9") is False
    assert len(downs) == 1


def test_the_teardown_after_a_moved_route_gets_the_root_of_the_association(monkeypatch):
    """F5. Without `root` the teardown reads a different control directory from the one that
    `_wpa_up` used."""
    downs = []
    _link(monkeypatch, "wlan9", downs=downs)
    assert ch.wifi_up("ezshare", guard_dev="eno1", iface="wlan9", root="/made/up/root") is False
    assert downs == [{"profile": "ezshare", "iface": "wlan9", "root": "/made/up/root"}]


# ── F9: the device table ────────────────────────────────────────────────────────────────────────────
def test_a_device_table_that_was_not_read_blocks_and_an_empty_table_permits():
    assert ch.blocking_devices(None) == [ch.DEVICE_TABLE_UNREAD]
    assert ch.blocking_devices({}) == []
    assert ch.DEVICE_TABLE_UNREAD == "device table (not read)"


# ── F8: the nights of the request that the card does not hold ───────────────────────────────────────
_ROOT = _row("STR.EDF") + _dir("DATALOG", "dir?dir=A:%5CDATALOG") + _foot(2)
_DATALOG = (
    _dir("20260724", "dir?dir=A:%5CDATALOG%5C20260724") + _dir("20260725", "dir?dir=A:%5CDATALOG%5C20260725") + _foot(2)
)
_PAGES = {
    "dir?dir=A:": _ROOT,
    "dir?dir=A:%5CDATALOG": _DATALOG,
    "dir?dir=A:%5CDATALOG%5C20260724": _row("a.edf") + _foot(1),
    "dir?dir=A:%5CDATALOG%5C20260725": _row("b.edf") + _foot(1),
    "download?file=STR.EDF": b"s",
    "download?file=a.edf": b"a",
    "download?file=b.edf": b"b",
}


def test_each_night_of_the_request_that_the_card_does_not_hold_is_named_in_order(tmp_path, monkeypatch):
    _serve(monkeypatch, _PAGES)
    st = ch.harvest(str(tmp_path), nights={"20260727", "20260725", "20260726"})
    assert st["nights_absent"] == ["20260726", "20260727"]
    assert st["nights"] == 1 and st["errors"] == [], "an absent night is no error of the walk"


def test_a_request_that_the_card_holds_in_full_names_no_night(tmp_path, monkeypatch):
    _serve(monkeypatch, _PAGES)
    st = ch.harvest(str(tmp_path), nights={"20260724", "20260725"})
    assert st["nights_absent"] == []


def test_a_request_for_all_nights_states_no_absent_night(tmp_path, monkeypatch):
    _serve(monkeypatch, _PAGES)
    st = ch.harvest(str(tmp_path))
    assert st["nights_absent"] is None
    assert st["nights"] == 2


def test_a_DATALOG_that_was_not_listed_states_no_absent_night(tmp_path, monkeypatch):
    """The card was not asked, so the nights are unknown. They are not absent."""
    _serve(monkeypatch, {**_PAGES, "dir?dir=A:%5CDATALOG": OSError("made-up reset")})
    st = ch.harvest(str(tmp_path), nights={"20260726"}, retries=1)
    assert st["nights_absent"] is None
    assert st["nights_on_card"] is None


# ── F3: the manual pull ─────────────────────────────────────────────────────────────────────────────
def _pull(tmp_path, cpap):
    seen = []
    with pytest.MonkeyPatch.context() as mp:
        _stub(mp, seen=seen)
        status, _ = _post(_app(tmp_path, cpap=cpap))
    assert status == 200
    return {c["op"]: c for c in seen}


def test_the_manual_pull_uses_the_interface_of_the_config_for_up_and_for_down(tmp_path):
    ops = _pull(tmp_path, {**CFG, "wifi_iface": "wlan9"})
    assert ops["up"]["iface"] == "wlan9"
    assert ops["down"]["iface"] == "wlan9"


def test_the_manual_pull_with_no_interface_in_the_config_lets_the_link_code_find_it(tmp_path):
    for cpap in (dict(CFG), {**CFG, "wifi_iface": ""}, {**CFG, "wifi_iface": None}):
        ops = _pull(tmp_path, cpap)
        assert ops["up"]["iface"] is None
        assert ops["down"]["iface"] is None


def test_the_manual_pull_gives_the_fetch_limits_of_the_config_to_the_walk(tmp_path):
    kw = _pull(tmp_path, {**CFG, "timeout_sec": 7, "retries": 5})["harvest"]["kw"]
    assert kw["timeout"] == 7
    assert kw["retries"] == 5
