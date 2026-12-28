# tepna-capture — tests/test_cpap_wifi_commands.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# WHAT `wifi_up` HANDS TO ITS BACKEND, and the default-route guard around it. The commands of the wpa
# backend itself are in test_cpap_wpa_up.py, and what root does with them is in
# test_tepna_cpap_wifi_sh.py.

import cpap_harvest as ch
import pytest


# ── default_route_dev: the box's lifeline probe ─────────────────────────────────────────────────────
def test_the_default_route_is_read_with_exactly_this_command(monkeypatch):
    """`ip route show default` is the whole probe. Asking a different question — or asking it without
    capturing the answer — makes the guard compare None to None and conclude the lifeline is fine."""
    seen = {}

    class P:
        returncode = 0
        stdout = "default via 192.168.0.1 dev eno1 proto dhcp metric 100\n"

    def fake_run(argv, **kw):
        seen["argv"], seen["kw"] = list(argv), kw
        return P()

    monkeypatch.setattr(ch.subprocess, "run", fake_run)

    assert ch.default_route_dev() == "eno1"
    assert seen["argv"] == ["ip", "route", "show", "default"]
    assert seen["kw"]["capture_output"] is True, "an uncaptured answer is no answer"
    assert seen["kw"]["text"] is True, "the output is parsed as text, not bytes"
    assert seen["kw"]["timeout"] == 10


def test_no_default_route_reads_as_none_not_as_a_crash(monkeypatch):
    class P:
        returncode = 0
        stdout = ""

    monkeypatch.setattr(ch.subprocess, "run", lambda argv, **kw: P())
    assert ch.default_route_dev() is None


# ── wifi_up: what reaches the backend, and the guard ────────────────────────────────────────────────
def _wpa_backend(monkeypatch, tmp_path, ifaces=("wlan9", "wlp10s0")):
    """Select the wpa backend against a fake /sys/class/net, rather than stubbing os.path.isdir —
    which is global for the duration and answers True to every caller in the process, pytest included."""
    monkeypatch.setattr(ch, "backend", lambda: "wpa")
    net = tmp_path / "net"
    for i in ifaces:
        (net / i).mkdir(parents=True)
    monkeypatch.setattr(ch, "SYS_NET", str(net))


def test_every_association_parameter_reaches_the_backend_in_order(monkeypatch, tmp_path):
    """Seven positional values, and two of them are the SSID and the PSK — transposed, the box spends
    45 s trying to associate to a network named `88888888`."""
    _wpa_backend(monkeypatch, tmp_path)
    seen = {}

    def fake_up(*a):
        seen["args"] = a
        return True

    monkeypatch.setattr(ch, "_wpa_up", fake_up)

    assert (
        ch.wifi_up(
            "ezshare",
            timeout=33.0,
            ssid="ez Share",
            psk="88888888",
            iface="wlan9",
            addr=ch.WPA_ADDR,
            root="/srv/tepna",
        )
        is True
    )
    assert seen["args"] == ("wlan9", "ez Share", "88888888", ch.WPA_ADDR, 33.0)


def test_an_explicit_interface_wins_and_none_falls_back_to_discovery(monkeypatch, tmp_path):
    """`iface or default_wifi_iface()`. An `and` there inverts it exactly: the explicit setting is
    discarded, and omitting it yields None — which then fails deep inside `ip link`, reported as a
    `wifi_profile` fault (§E5, the mis-aimed reason this default was introduced to fix)."""
    _wpa_backend(monkeypatch, tmp_path)
    monkeypatch.setattr(ch, "default_wifi_iface", lambda: "wlp10s0")
    seen = []
    monkeypatch.setattr(ch, "_wpa_up", lambda *a: (seen.append(a[0]), True)[1])

    ch.wifi_up("ezshare", iface="wlan9")
    ch.wifi_up("ezshare", iface=None)
    assert seen == ["wlan9", "wlp10s0"]


def test_a_moved_default_route_tears_down_the_interface_it_brought_up(monkeypatch, tmp_path):
    """The headline guard: we would rather skip a day of CPAP files than strand the box. The teardown
    must name the SAME interface — dropping it makes wifi_down tear down whatever discovery returns,
    leaving the card associated and still holding the default route."""
    _wpa_backend(monkeypatch, tmp_path)
    monkeypatch.setattr(ch, "default_wifi_iface", lambda: "wlp10s0")
    monkeypatch.setattr(ch, "_wpa_up", lambda *a: True)
    monkeypatch.setattr(ch, "default_route_dev", lambda: "wlan9")  # the card took the route
    seen = {}
    monkeypatch.setattr(ch, "wifi_down", lambda profile, **kw: seen.update(profile=profile, **kw))

    assert ch.wifi_up("ezshare", guard_dev="eno1", iface="wlan9") is False
    assert seen == {"profile": "ezshare", "iface": "wlan9", "root": None}


def test_an_unmoved_default_route_is_left_alone(monkeypatch, tmp_path):
    _wpa_backend(monkeypatch, tmp_path)
    monkeypatch.setattr(ch, "_wpa_up", lambda *a: True)
    monkeypatch.setattr(ch, "default_route_dev", lambda: "eno1")
    monkeypatch.setattr(ch, "wifi_down", lambda *a, **k: pytest.fail("must not tear down a good link"))
    assert ch.wifi_up("ezshare", guard_dev="eno1", iface="wlan9") is True


def test_the_nmcli_branch_hardens_the_named_profile_before_raising_it(monkeypatch):
    """`harden_profile` is what pins ipv4.never-default. Applied to the wrong profile — or to None — the
    card is free to become the default gateway, which is the exact loss the guard then has to catch."""
    monkeypatch.setattr(ch, "backend", lambda: "nmcli")
    seen = []
    monkeypatch.setattr(ch, "harden_profile", lambda p: (seen.append(("harden", p)), True)[1])
    monkeypatch.setattr(ch, "_nmcli", lambda argv, t: (seen.append(("nmcli", list(argv), t)), True)[1])

    assert ch.wifi_up("ezshare", timeout=33.0, iface="wlan9") is True
    assert seen == [("harden", "ezshare"), ("nmcli", ["connection", "up", "ezshare"], 33.0)]
