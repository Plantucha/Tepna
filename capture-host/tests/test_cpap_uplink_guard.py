# SPDX-FileCopyrightText: Copyright 2026 Michal Planicka
# SPDX-License-Identifier: Apache-2.0
"""A box with Wi-Fi as its uplink keeps its link through the CPAP harvest (CW1, CW3, Tern #27060).

Each interface is made up. Each helper verb, each nmcli call and each route read is a stub, so no test
sends a command to this host."""

import asyncio
import contextlib
import logging

import capture
import cpap_harvest as ch
import pytest

CARD = "wlan9"
WIRE = "eth9"


@pytest.fixture
def box(monkeypatch, tmp_path):
    """A box whose helper and nmcli calls are recorded. `box["route"]` is the answer of the route probe."""
    b = {"calls": [], "route": WIRE, "backend": "wpa", "start_rc": 0}

    def _card(verb, iface, *a, **k):
        b["calls"].append((verb, iface))
        return (b["start_rc"], "") if verb == "start" else (0, "")

    def _nm(args, timeout):
        b["calls"].append(("nmcli", args[1]))
        return True

    monkeypatch.setattr(ch, "backend", lambda: b["backend"])
    monkeypatch.setattr(ch, "default_route_dev", lambda: b["route"])
    monkeypatch.setattr(ch, "_card_wifi", _card)
    monkeypatch.setattr(ch, "_nmcli", _nm)
    monkeypatch.setattr(ch, "harden_profile", lambda p: b["calls"].append(("harden", p)) or True)
    monkeypatch.setattr(ch, "associated", lambda iface, *a: True)
    monkeypatch.setattr(ch, "_live_supplicants", lambda iface: [])
    monkeypatch.setattr(ch, "SYS_NET", str(tmp_path))
    (tmp_path / CARD).mkdir()
    return b


# ── CW1: the join ───────────────────────────────────────────────────────────────────────────────────
# The three cases of #27054 all arrive here as one input: the uplink stayed, so the card interface holds
# the route. They differ in what the join would have met, and none of that may be reached.
@pytest.mark.parametrize("start_rc", [0, 255])
@pytest.mark.parametrize("backend", ["wpa", "nmcli"])
def test_an_uplink_on_the_card_interface_refuses_with_no_command(box, caplog, backend, start_rc):
    box.update(route=CARD, backend=backend, start_rc=start_rc)
    with caplog.at_level(logging.ERROR):
        assert ch.wifi_up("card", 5.0, CARD, iface=CARD) is False
    assert box["calls"] == []
    assert f"uses the card interface '{CARD}' as its uplink" in caplog.text


def test_the_refusal_reads_the_interface_that_the_code_found_by_itself(box, monkeypatch):
    monkeypatch.setattr(ch, "default_wifi_iface", lambda *a: CARD)
    box["route"] = CARD
    assert ch.wifi_up("card", 5.0, CARD) is False
    assert box["calls"] == []


@pytest.mark.parametrize("backend", ["wpa", "nmcli"])
def test_control_an_uplink_on_the_wire_still_joins_the_card(box, backend):
    box["backend"] = backend
    assert ch.wifi_up("card", 5.0, WIRE, iface=CARD) is True
    assert box["calls"]


def test_the_guard_still_takes_down_a_card_that_took_the_route(box):
    """Condition 4: the check is not in `wifi_down`, so this teardown is not refused."""
    box["route"] = CARD
    assert ch.wifi_up("card", 5.0, WIRE, iface=CARD) is False
    assert ("stop", CARD) in box["calls"]


def test_a_route_that_was_not_read_refuses_the_join_and_says_so(box, caplog):
    with caplog.at_level(logging.ERROR):
        assert ch.wifi_up("card", 5.0, ch.ROUTE_UNREAD, iface=CARD) is False
    assert box["calls"] == [] and "the default route could not be read before associating" in caplog.text


# ── CW3: the release at the start and at the end of the task ────────────────────────────────────────
def test_a_release_with_the_route_on_the_card_interface_sends_no_command(box, caplog):
    box["route"] = CARD
    with caplog.at_level(logging.INFO):
        assert ch.wifi_release("card", iface=CARD) is False
    assert box["calls"] == [] and f"uses '{CARD}' as its uplink" in caplog.text


def test_a_release_with_a_route_that_was_not_read_sends_no_command_and_warns(box, caplog):
    box["route"] = ch.ROUTE_UNREAD
    with caplog.at_level(logging.WARNING):
        assert ch.wifi_release("card", iface=CARD) is False
    assert box["calls"] == []
    assert [r.levelname for r in caplog.records] == ["WARNING"]
    assert f"the default route could not be read — leaving '{CARD}' as it is" in caplog.text


@pytest.mark.parametrize("route", [WIRE, None])
def test_a_release_with_the_route_elsewhere_gives_each_argument_to_the_teardown(box, monkeypatch, route):
    seen = []
    monkeypatch.setattr(ch, "wifi_down", lambda *a: seen.append(a) or True)
    box["route"] = route
    assert ch.wifi_release("card", 12.0, CARD, "/made-up") is True
    assert ch.wifi_release("card", iface=CARD) is True
    assert seen == [("card", 12.0, CARD, "/made-up"), ("card", 30.0, CARD, None)]


def test_a_release_with_no_interface_finds_it_and_judges_that_one(box, monkeypatch):
    monkeypatch.setattr(ch, "default_wifi_iface", lambda *a: CARD)
    box["route"] = CARD
    assert ch.wifi_release("card") is False and box["calls"] == []
    box["route"] = WIRE
    ch.wifi_release("card")
    assert ("stop", CARD) in box["calls"]


# ── CW3: the two calls of the task itself ───────────────────────────────────────────────────────────
def _task(monkeypatch, tmp_path, end=None):
    """Run the CPAP task with a made-up loop. `end` is what the loop raises."""

    async def _loop(*a, **k):
        if end is not None:
            raise end

    monkeypatch.setattr(capture, "_cpap_loop", _loop)
    cfg = {"cpap": {"enabled": True, "wifi_iface": CARD, "wifi_profile": "card"}}
    with contextlib.suppress(RuntimeError):
        asyncio.run(capture.cpap_poller(cfg, str(tmp_path)))


@pytest.mark.parametrize("end", [None, RuntimeError("made up")])
@pytest.mark.parametrize("route", [CARD, ch.ROUTE_UNREAD])
def test_the_task_leaves_the_uplink_alone_at_its_start_and_at_its_end(box, monkeypatch, tmp_path, route, end):
    box["route"] = route
    _task(monkeypatch, tmp_path, end)
    assert box["calls"] == []


@pytest.mark.parametrize("end", [None, RuntimeError("made up")])
def test_the_task_ends_an_old_association_when_the_route_is_on_the_wire(box, monkeypatch, tmp_path, end):
    """Condition 5: a card that a killed run left is released at the start, and again at the end."""
    _task(monkeypatch, tmp_path, end)
    assert box["calls"].count(("stop", CARD)) == 2
