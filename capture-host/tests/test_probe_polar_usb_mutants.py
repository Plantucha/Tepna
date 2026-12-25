# tepna-capture — tests that fix the values of probe_polar_usb that no other test reads
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# The diff-scoped mutation check of PR #8890 named 28 changes that kept the suite green. Each test
# here reads one of those values. Every uevent and every reply is made up; no test opens a device node.
import builtins

import probe_polar_usb as probe
import pytest
from test_probe_polar_usb_checks import _FD, _Dev, _entry, _install, _packets, _report

_POLAR = "HID_ID=0003:00000DA4:00000008\n"


def _one_node(tmp_path, monkeypatch, uevent):
    d = tmp_path / "hidraw3" / "device"
    d.mkdir(parents=True)
    (d / "uevent").write_text(uevent, encoding="utf-8")
    seen = []
    monkeypatch.setattr(probe.glob, "glob", lambda pat: seen.append(pat) or [str(tmp_path / "hidraw3")])
    return seen


# ── fetch ────────────────────────────────────────────────────────────────────────────────────────────


def test_a_reply_that_is_ready_at_the_deadline_itself_is_not_read(monkeypatch):
    dev = _Dev([_report(_entry(b"a"), end=True)])
    _install(monkeypatch, dev)
    calls = {"select": 0, "clock": 0}

    def _select(rl, wl, xl, timeout):
        calls["select"] += 1
        return ([], [], []) if calls["select"] == 1 else ([_FD], [], [])  # 1st call is the drain

    def _clock():
        calls["clock"] += 1
        return 100.0 if calls["clock"] == 1 else 108.0  # the deadline is 100.0 + 8.0

    monkeypatch.setattr(probe.select, "select", _select)
    monkeypatch.setattr(probe.time, "monotonic", _clock)
    r = probe.fetch("/dev/hidraw0", "/U/0/", window=8.0)
    assert dev.reads == 0 and r["real"] == 0 and r["ok"] is False


def test_only_the_first_real_packet_is_read_as_the_initial_one(monkeypatch):
    dev = _Dev(_packets([_entry(f"{i:02d}".encode()) for i in range(20)]))
    assert len(dev.replies) == 3
    _install(monkeypatch, dev)
    flags, real_body = [], probe.reply_body
    monkeypatch.setattr(probe, "reply_body", lambda rep, initial: flags.append(initial) or real_body(rep, initial))
    assert probe.fetch("/dev/hidraw0", "/U/0/")["entry_count"] == 20
    assert flags[0] is True and flags[1] is False and flags[2] is False


def test_a_reply_with_entries_has_no_head(monkeypatch):
    _install(monkeypatch, _Dev([_report(_entry(b"a"), end=True)]))
    r = probe.fetch("/dev/hidraw0", "/U/0/")
    assert r["ok"] is True and r["head"] is None


def test_the_head_of_a_reply_with_no_entries_is_its_first_48_bytes(monkeypatch):
    _install(monkeypatch, _Dev([_report(b"\x0b" * 50, end=True)]))
    r = probe.fetch("/dev/hidraw0", "/U/0/")
    assert r["bytes"] == 50 and not r["ok"]
    assert r["head"] == "0b" * 48


# ── find_device ──────────────────────────────────────────────────────────────────────────────────────


def test_the_walk_asks_for_the_hidraw_nodes_of_sysfs(tmp_path, monkeypatch):
    seen = _one_node(tmp_path, monkeypatch, _POLAR)
    assert probe.find_device() == ("/dev/hidraw3", None)
    assert seen == ["/sys/class/hidraw/hidraw*"]


def test_the_uevent_is_read_as_utf8_and_not_in_the_locale_of_the_host(tmp_path, monkeypatch):
    _one_node(tmp_path, monkeypatch, _POLAR)
    kw, real_open = [], builtins.open

    def _spy(*a, **k):
        kw.append(k)
        return real_open(*a, **k)

    monkeypatch.setattr(builtins, "open", _spy)
    assert probe.find_device() == ("/dev/hidraw3", None)
    assert kw == [{"encoding": "utf-8"}]


def test_a_serial_keeps_every_equals_sign_after_the_first(tmp_path, monkeypatch):
    _one_node(tmp_path, monkeypatch, _POLAR + "HID_UNIQ=AB=CD=EF\n")
    assert probe.find_device() == ("/dev/hidraw3", "AB=CD=EF")


@pytest.mark.parametrize(
    "value",
    ["0003:00000DA4:00000008=7:1:2", "0003:00000DA4=0:00000DA4:00000008"],
    ids=["ids-before-the-sign", "ids-after-the-sign"],
)
def test_an_id_value_with_an_equals_sign_is_read_whole_and_matches_nothing(tmp_path, monkeypatch, value):
    _one_node(tmp_path, monkeypatch, f"HID_ID={value}\n")
    assert probe.find_device() is None


# ── main ─────────────────────────────────────────────────────────────────────────────────────────────


def test_the_help_text_names_each_of_the_three_options(capsys):
    with pytest.raises(SystemExit):
        probe.main(["--help"])
    out = " ".join(capsys.readouterr().out.split())
    assert "PS-FTP path to GET (a directory lists)" in out
    assert "hidraw node; default = autodetect by USB id" in out
    assert "seconds to wait for the reply" in out


def test_no_device_prints_one_error_record_with_an_indent_of_two(monkeypatch, capsys):
    monkeypatch.setattr(probe, "find_device", lambda: None)
    assert probe.main([]) == 1
    want = '{\n  "error": "no Polar hidraw device found \\u2014 is the dock on USB?"\n}\n'
    assert capsys.readouterr().out == want
