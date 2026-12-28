# tepna-capture — tests/test_cpap_no_sudo.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# THE CPAP HARVEST MUST NOT NEED ROOT WHEN THE CARD IS ALREADY REACHABLE.
#
# Every privileged step in the harvest exists to join the card's own Wi-Fi AP: ip link,
# wpa_supplicant, wpa_cli, ip addr add, and the teardown — all `sudo -n`. The DOWNLOAD is a plain
# unauthenticated HTTP GET and never needed a privilege. Observed 2026-07-28: the 13:00 run died at
# `sudo -n mkdir -p` with "interactive authentication is required" and skipped the day, with the
# night's therapy data one HTTP request away.
#
# An ez Share card can run in station mode on the house network, at which point the box reaches it
# over the existing uplink. These tests pin the probe that lets the same build serve both deployments.

import cpap_harvest

import pytest


def test_reachable_is_false_when_nothing_answers():
    """A closed port is 'no', not an exception. The probe is a routing question, and a harvest must
    never die because the card is simply not there today."""
    assert cpap_harvest.reachable("http://127.0.0.1:9", timeout=0.5) is False


def test_reachable_is_false_on_a_bad_host_rather_than_raising():
    assert cpap_harvest.reachable("http://cpap.invalid.", timeout=0.5) is False


def test_reachable_answers_true_against_a_live_listener(tmp_path):
    """A card in station mode is an ordinary HTTP host. Served locally so the test needs no network."""
    import http.server
    import threading

    class Quiet(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200)
            self.send_header("Content-Length", "2")
            self.end_headers()
            self.wfile.write(b"ok")

        def log_message(self, *a):
            pass

    srv = http.server.HTTPServer(("127.0.0.1", 0), Quiet)
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    try:
        base = "http://127.0.0.1:%d" % srv.server_address[1]
        assert cpap_harvest.reachable(base, timeout=3.0) is True
    finally:
        srv.shutdown()
        srv.server_close()


def test_the_probe_is_unprivileged_by_construction():
    """The whole point: no privilege escalation, no interface manipulation, no subprocess. If the probe
    ever grows one, the sudo-free deployment silently stops being sudo-free.

    Scanned on the parsed CODE with the docstring stripped, not on the raw source: the function's own
    prose explains what it avoids, so a naive text scan matches the explanation and fails for the wrong
    reason. (It did, first run — the same trap as the ansBalance source pin.)"""
    import ast
    import inspect
    import textwrap

    fn = ast.parse(textwrap.dedent(inspect.getsource(cpap_harvest.reachable))).body[0]
    if fn.body and isinstance(fn.body[0], ast.Expr) and isinstance(fn.body[0].value, ast.Constant):
        fn.body = fn.body[1:]  # drop the docstring; keep the code
    code = ast.unparse(fn)
    for banned in ("sudo", "_sh", "subprocess", "wpa_", "ip link", "ip addr"):
        assert banned not in code, f"the reachability probe must stay unprivileged — found {banned!r}"


# ══════════════════════════════════════════════════════════════════════════════════════════════════
# THE LOOP MUST NOT ASSOCIATE WHEN IT DOES NOT HAVE TO
# ══════════════════════════════════════════════════════════════════════════════════════════════════
import asyncio
import datetime as dt

import capture


CFG = {
    "cpap": {
        "enabled": True,
        "at_hour": 13,
        "wifi_profile": "ezshare",
        "base_url": "http://192.168.4.1",
        "dest_subdir": "captures/cpap",
        "max_run_sec": 60,
        "timeout_sec": 5,
        "retries": 2,
    }
}


def _at(hour=13):
    class _DT(dt.datetime):
        @classmethod
        def now(cls, tz=None):
            return cls(2026, 7, 28, hour, 5, 0)

    return _DT


_UP = {"joins": True, "raises": None}  # what the fake `wifi_up` answers, and the step that raises


def _drive(monkeypatch, tmp_path, *, reachable, ticks=2):
    """Run one due cycle of the real poller with the card either already reachable or not."""
    seen = {"up": 0, "down": 0, "harvest": 0}

    def _up(profile, timeout=45.0, guard_dev=None, ssid="ez Share", psk="88888888", iface=None, addr=None, root=None):
        seen["up"] += 1
        if _UP["raises"] == "up":
            raise OSError("no such device")
        return _UP["joins"]

    def _down(profile, timeout=30.0, iface=None, root=None):
        seen["down"] += 1
        if _UP["raises"] == "down" and seen["harvest"]:  # the loop also calls it at its start
            raise OSError("no such device")
        return True

    def _harvest(*a, **k):
        seen["harvest"] += 1
        return {
            "files": 5,
            "bytes": 10,
            "skipped": 0,
            "nights": 1,
            "short": [],
            "errors": [],
            "partial": False,
            "nights_on_card": 197,
        }

    monkeypatch.setattr(cpap_harvest, "reachable", lambda base, timeout=5.0: reachable)
    monkeypatch.setattr(cpap_harvest, "default_route_dev", lambda: "eno1")
    monkeypatch.setattr(cpap_harvest, "wifi_up", _up)
    monkeypatch.setattr(cpap_harvest, "wifi_down", _down)
    monkeypatch.setattr(cpap_harvest, "harvest", _harvest)
    monkeypatch.setattr(capture._dt, "datetime", _at())

    calls = {"n": 0}

    async def fake_sleep(_s):
        calls["n"] += 1
        if calls["n"] >= ticks:
            capture._STOP.set()

    monkeypatch.setattr(capture.asyncio, "sleep", fake_sleep)
    # HERMETIC. `_cpap_loop` skips the day when `blocking_devices(STATUS["devices"])` reports anything
    # streaming — connected AND worn AND not charging. STATUS is module-global and other tests leave
    # devices in it, so without this the harvest is skipped as "busy" and the assertions below measure
    # nothing. These tests passed in isolation and failed in the full suite for exactly that reason:
    # a test that only holds when it runs alone is a test that passed for the wrong reason.
    saved = dict(capture.STATUS.get("devices") or {})
    capture.STATUS["devices"] = {}
    capture._STOP.clear()
    try:
        asyncio.run(capture.cpap_poller(CFG, str(tmp_path)))
    finally:
        capture._STOP.clear()
        capture.STATUS["devices"] = saved
    return seen


def test_a_reachable_card_is_harvested_with_no_association_at_all(tmp_path, monkeypatch):
    """The sudo-free deployment. Every privileged call in the harvest lives in wifi_up; if it never
    runs, the day's data came down without root."""
    seen = _drive(monkeypatch, tmp_path, reachable=True)
    assert seen["harvest"] == 1, "the card was reachable — it must still be harvested"
    assert seen["up"] == 0, "no association may be attempted when the card already answers"


def test_an_unreachable_card_still_associates(tmp_path, monkeypatch):
    """The AP deployment is untouched — this is a new path, not a replacement."""
    seen = _drive(monkeypatch, tmp_path, reachable=False)
    assert seen["harvest"] == 1
    assert seen["up"] == 1, "an unreachable card must still be associated to"


def test_the_teardown_never_closes_a_link_it_did_not_open(tmp_path, monkeypatch):
    """cpap_poller ALWAYS brackets the loop with a wifi_down — once at startup to clear a stale
    association left by a crashed run, once on exit. Those are correct and unconditional, so the
    thing to measure is the IN-LOOP teardown: it must fire on the associated path and not on the
    direct one, because tearing down on the direct path would attack the SYSTEM supplicant sharing
    that interface — the collateral the private ctrl_interface exists to prevent."""
    # A ROOT EACH. Both drives share a frozen clock, so with one root the first run completes a
    # harvest job stamped for that window and the second is correctly skipped by reconciliation
    # (§6, 2026-09-06) — which zeroes the in-loop teardown this test is counting. Two runs, two boxes.
    (tmp_path / "a").mkdir()
    (tmp_path / "b").mkdir()
    direct = _drive(monkeypatch, tmp_path / "a", reachable=True)["down"]
    associated = _drive(monkeypatch, tmp_path / "b", reachable=False)["down"]
    assert associated - direct == 1, (
        f"exactly one extra teardown belongs to the associated path (direct={direct}, associated={associated})"
    )


# ══════════════════════════════════════════════════════════════════════════════════════════════════
# ASSOCIATION IS CONFIRMED FROM /sys, NOT FROM wpa_cli
# ══════════════════════════════════════════════════════════════════════════════════════════════════
# wpa_cli creates its own CLIENT socket under /tmp, and the unit runs ProtectSystem=strict — so every
# status poll failed with "Read-only file system" even when wpa_supplicant was up and associated. The
# harvest reported "did not associate within 45s" for a radio that had associated in four seconds.
#
# Measured against the real radio and the real card, side by side with wpa_cli:
#     link down          carrier unreadable (EINVAL)   -> NOT associated
#     up, not associated carrier=0    wpa_state=SCANNING
#     associated         carrier=1    wpa_state=COMPLETED


def _sysfs(tmp_path, carrier=None, operstate="up", iface="wlan9"):
    """A fake /sys/class/net. `carrier=None` means the file is absent — the EINVAL a DOWN link really
    produces. Injected as a path rather than by patching builtins.open, which reaches far beyond the
    code under test."""
    net = tmp_path / "net" / iface
    net.mkdir(parents=True, exist_ok=True)
    if carrier is not None:
        (net / "carrier").write_text(f"{carrier}\n")
    if operstate is not None:
        (net / "operstate").write_text(f"{operstate}\n")
    return str(tmp_path / "net")


def test_carrier_1_is_associated(tmp_path):
    assert cpap_harvest.associated("wlan9", _sysfs(tmp_path, carrier=1)) is True


def test_carrier_0_is_not_associated(tmp_path):
    assert cpap_harvest.associated("wlan9", _sysfs(tmp_path, carrier=0)) is False


def test_a_down_link_reads_as_NOT_associated_not_as_unknown(tmp_path):
    """The EINVAL case. A down link is a definite no — answering `None` there would send the caller to
    the wpa_cli fallback that cannot run, which is the whole failure being removed."""
    assert cpap_harvest.associated("wlan9", _sysfs(tmp_path, carrier=None, operstate="down")) is False


def test_an_unreadable_interface_is_UNKNOWN_so_the_fallback_can_run(tmp_path):
    """Only a driver that exposes neither file gets `None` — and only that case may consult wpa_cli."""
    (tmp_path / "net" / "wlan9").mkdir(parents=True)
    assert cpap_harvest.associated("wlan9", str(tmp_path / "net")) is None


def test_no_carrier_but_a_live_operstate_is_UNKNOWN_not_a_no(tmp_path):
    """`operstate` only settles the question when it says "down". A driver reporting `dormant` or
    `unknown` with no carrier file has told us nothing, so the answer is None and wpa_cli gets its
    turn — reading "not down" as "associated" would fabricate a success."""
    assert cpap_harvest.associated("wlan9", _sysfs(tmp_path, carrier=None, operstate="dormant")) is None


@pytest.mark.parametrize(
    "reachable, card_joins, want", [(True, True, [None]), (False, True, [False]), (False, False, [False])]
)
def test_each_harvest_gives_the_radio_back_only_if_it_took_it(tmp_path, monkeypatch, reachable, card_joins, want):
    """The join at the start of the daemon stays away while the count is not 0. A harvest that takes the
    radio and does not give it back would keep the uplink down until the next restart."""
    import wifi_uplink

    monkeypatch.setattr(wifi_uplink, "_harvests", 0)
    monkeypatch.setattr(wifi_uplink, "_RADIO", asyncio.Lock())
    given = []
    real = wifi_uplink.resume_after_harvest

    async def down(runner=None):
        return {"ok": True, "state": "down"}

    async def resume(root, suspended, harvest_ok=None, runner=None):
        given.append((suspended, wifi_uplink._harvests))
        return await real(root, suspended, harvest_ok, runner)

    monkeypatch.setattr(wifi_uplink, "status", down)
    monkeypatch.setattr(wifi_uplink, "resume_after_harvest", resume)
    if not card_joins:
        monkeypatch.setitem(_UP, "joins", False)
    _drive(monkeypatch, tmp_path, reachable=reachable)
    assert [s for s, _n in given] == want
    assert [n for _s, n in given] == [0 if reachable else 1]
    assert wifi_uplink._harvests == 0


@pytest.mark.parametrize("step", ["up", "down", "job"])
def test_a_step_that_raises_still_gives_the_radio_back(tmp_path, monkeypatch, caplog, step):
    """A hold that stays would stop the uplink from coming back after each later harvest."""
    import wifi_uplink

    monkeypatch.setattr(wifi_uplink, "_harvests", 0)
    monkeypatch.setattr(wifi_uplink, "_owed", False)
    monkeypatch.setattr(wifi_uplink, "_choice", None)
    monkeypatch.setattr(wifi_uplink, "_RADIO", asyncio.Lock())
    held = []
    real = wifi_uplink.resume_after_harvest

    async def down(runner=None):
        return {"ok": True, "state": "down"}

    async def resume(root, suspended, harvest_ok=None, runner=None):
        held.append(wifi_uplink._harvests)
        return await real(root, suspended, harvest_ok, runner)

    def no_disk(*_a):
        raise OSError("the disk is full")

    monkeypatch.setattr(wifi_uplink, "status", down)
    monkeypatch.setattr(wifi_uplink, "resume_after_harvest", resume)
    if step == "job":
        monkeypatch.setitem(_UP, "joins", False)
        monkeypatch.setattr(capture, "_cpap_fail_job", no_disk)
    else:
        monkeypatch.setitem(_UP, "raises", step)
    if step == "up":
        assert _drive(monkeypatch, tmp_path, reachable=False)["harvest"] == 0
        assert "the association with the card failed: OSError('no such device')" in caplog.text
    else:
        with pytest.raises(OSError, match="no such device" if step == "down" else "the disk is full"):
            _drive(monkeypatch, tmp_path, reachable=False)
    assert held == [1] and wifi_uplink._harvests == 0
