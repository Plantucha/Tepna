# tepna-capture — tests/test_probe_and_card_call_details.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# WHAT ONE STEP HANDS TO THE NEXT in the box scripts: the arguments, the defaults and the words of a
# failure. The tests beside this file read the results, and a wrong argument can give the same result.

import asyncio
import datetime as _dt
import json

import cpap_harvest as ch
import polar_pmd as pmd
import probe_pmd_surface as probe
import probe_verity_survey as psv
import pytest


def _run(c):
    return asyncio.run(c)


def _spy_open(monkeypatch, module):
    """Record the keywords of each `open` in `module`; the file is still written."""
    seen = []

    def spy(*a, **k):
        seen.append(k)
        return open(*a, **k)

    monkeypatch.setattr(module, "open", spy, raising=False)
    return seen


# ── the card's Wi-Fi ────────────────────────────────────────────────────────────────────────────────
def test_the_card_helper_runs_as_root_and_is_not_quiet_unless_asked(monkeypatch):
    calls = []
    monkeypatch.setattr(ch.helper_path, "resolve", lambda name: f"/lib/{name}")
    monkeypatch.setattr(ch.helper_path, "grant_warning", lambda path: None)
    monkeypatch.setattr(ch, "_sh", lambda argv, timeout, **k: calls.append((argv, timeout, k)) or (0, ""))
    assert ch._card_wifi("status", "wlx0", "a", timeout=8) == (0, "")
    ch._card_wifi("stop", "wlx0", timeout=9, quiet=True, stdin="s")
    helper = f"/lib/{ch.CARD_WIFI_HELPER}"
    assert calls == [
        ([helper, "status", "wlx0", "a"], 8, {"sudo": True, "quiet": False, "stdin": None}),
        ([helper, "stop", "wlx0"], 9, {"sudo": True, "quiet": True, "stdin": "s"}),
    ]


def test_a_key_that_cannot_be_used_is_named_with_the_card(monkeypatch, caplog):
    monkeypatch.setattr(ch.wifi_join, "validate_passphrase", lambda ssid, psk: (False, "too short"))
    assert ch._wpa_up("wlx0", "s", "p", ch.WPA_ADDR, 5) is False
    assert caplog.messages == ["cpap: the card's network name or key cannot be used — too short"]


def test_a_helper_that_is_not_installed_is_named_with_the_card(monkeypatch, caplog):
    monkeypatch.setattr(ch, "_card_wifi", lambda *a, **k: (126, "no root-owned copy"))
    assert ch._wpa_up("wlx0", "s", "88888888", ch.WPA_ADDR, 5) is False
    assert caplog.messages == ["cpap: the card's Wi-Fi was not started — no root-owned copy"]


def test_the_association_is_read_on_the_interface_that_was_started(monkeypatch):
    asked = []
    monkeypatch.setattr(ch, "_card_wifi", lambda *a, **k: (0, ""))
    monkeypatch.setattr(ch, "associated", lambda iface: asked.append(iface) or True)
    assert ch._wpa_up("wlx0", "s", "88888888", ch.WPA_ADDR, 5) is True
    assert asked == ["wlx0"]


def test_the_two_networkmanager_calls_carry_their_time_limits(monkeypatch):
    calls = []
    monkeypatch.setattr(ch, "backend", lambda: "nmcli")
    monkeypatch.setattr(ch, "harden_profile", lambda profile: True)
    monkeypatch.setattr(ch, "_nmcli", lambda args, timeout: calls.append((args[1], timeout)) or True)
    assert ch.wifi_up("p") is True
    assert ch.wifi_up("p", timeout=7) is True
    assert ch.wifi_down("p") is True
    assert ch.wifi_down("p", timeout=8) is True
    assert calls == [("up", 45.0), ("up", 7), ("down", 30.0), ("down", 8)]


def test_the_card_radio_is_taken_down_on_the_named_interface_or_the_default(monkeypatch):
    downs = []
    monkeypatch.setattr(ch, "backend", lambda: "wpa")
    monkeypatch.setattr(ch, "default_wifi_iface", lambda: "wlx9")
    monkeypatch.setattr(ch, "_wpa_down", lambda iface: downs.append(iface) or True)
    assert ch.wifi_down("p", iface="wlx0") is True
    assert ch.wifi_down("p") is True
    assert downs == ["wlx0", "wlx9"]


def test_a_moved_default_route_names_the_old_and_the_new_device(monkeypatch, caplog):
    monkeypatch.setattr(ch, "backend", lambda: "nmcli")
    monkeypatch.setattr(ch, "harden_profile", lambda profile: True)
    monkeypatch.setattr(ch, "_nmcli", lambda args, timeout: True)
    monkeypatch.setattr(ch, "default_route_dev", lambda: "wlx0")
    assert ch.wifi_up("p", guard_dev="enp9s0") is False
    assert "default route moved 'enp9s0' -> 'wlx0'" in caplog.text


# ── the clock experiment of the PMD probe ───────────────────────────────────────────────────────────
_LOCAL = _dt.datetime(2026, 7, 1, 8, 0, 0)
_UTC = _dt.datetime(2026, 7, 1, 12, 0, 0)


def _clock_run(monkeypatch, offset, *, stamps=None, restore=None, **kw):
    """One run at a fixed wall clock. The host of the test can be on UTC, where a swap of the local and the
    UTC clock is not visible, so both clocks and the offset are given here."""

    class Now(_dt.datetime):
        @classmethod
        def now(cls, tz=None):
            t = _LOCAL if tz is None else _UTC
            return cls(t.year, t.month, t.day, t.hour, tzinfo=tz)

        def astimezone(self, tz=None):
            zone = None if offset is None else _dt.timezone(offset)
            return self.replace(tzinfo=zone)

    fake = type("fake_datetime", (), {"datetime": Now, "timezone": _dt.timezone})
    writes, asked = [], []

    async def reported(address, adapter):
        return _LOCAL

    async def stamp(address, adapter, meas=None):
        asked.append(meas)
        return stamps

    async def write(address, adapter, when=None, tz_offset_min=None):
        writes.append((when, tz_offset_min))
        if when is None and restore:
            raise restore

    monkeypatch.setattr(probe, "_dt", fake)
    monkeypatch.setattr(probe, "_get_local_time", reported)
    monkeypatch.setattr(probe, "sample_stamp", stamp)
    monkeypatch.setattr(probe, "_set_local_time", write)
    return _run(probe.clock_experiment("AA:BB", None, **kw)), writes, asked


@pytest.mark.parametrize(
    "offset, minutes",
    [
        (_dt.timedelta(hours=-4), -240),
        (_dt.timedelta(hours=5, minutes=30), 330),
        (-_dt.timedelta(hours=4, seconds=30), -241),  # a part of a minute rounds down, never to zero
        (None, 0),
    ],
)
def test_the_write_carries_the_local_time_and_its_offset(monkeypatch, offset, minutes):
    out, writes, _ = _clock_run(monkeypatch, offset, stamps=_UTC)
    assert out["wrote"] == {"local_civil": "2026-07-01T08:00:00", "tz_offset_min": minutes}
    assert writes == [(_LOCAL, minutes), (None, None)]


def test_each_look_records_the_two_host_clocks_and_the_two_device_clocks(monkeypatch):
    out, _, asked = _clock_run(monkeypatch, _dt.timedelta(hours=-4), stamps=_UTC, meas=pmd.PPG)
    for look in ("before", "after"):
        got = {k: v for k, v in out[look].items() if k != "verdict"}
        assert got == {
            "device_reports": "2026-07-01T08:00:00",
            "device_stamps": "2026-07-01T12:00:00",
            "host_local": "2026-07-01T08:00:00",
            "host_utc": "2026-07-01T12:00:00",
        }
    assert asked == [pmd.PPG, pmd.PPG]


def test_a_stream_with_no_stamp_is_recorded_as_no_stamp(monkeypatch):
    out, _, _ = _clock_run(monkeypatch, _dt.timedelta(hours=-4), stamps=None)
    assert out["before"]["device_stamps"] is None
    assert out["after"]["device_stamps"] is None


def test_a_failed_restore_names_its_error(monkeypatch):
    out, _, _ = _clock_run(monkeypatch, _dt.timedelta(hours=-4), stamps=_UTC, restore=OSError("link gone"))
    assert out["restored"].startswith("RESTORE FAILED (OSError: link gone) — ")


def test_the_sweep_gets_the_flag_choice_and_its_error_keeps_the_type(monkeypatch):
    seen = []

    async def sweep(address, adapter, out, extra_types):
        seen.append(extra_types)
        raise OSError("link gone")

    monkeypatch.setattr(probe, "_sweep_phase", sweep)
    assert _run(probe.run("AA:BB", None, False))["sweep_error"] == "OSError: link gone"
    _run(probe.run("AA:BB", None, False, True))
    assert seen == [False, True]


def test_the_pmd_report_file_is_written_as_utf8(monkeypatch, tmp_path, capsys):
    async def fake(*a, **k):
        return {"address": "AA:BB"}

    monkeypatch.setattr(probe, "run", fake)
    seen = _spy_open(monkeypatch, probe)
    probe.main(["--address", "AA:BB", "--json", str(tmp_path / "r.json")])
    capsys.readouterr()
    assert seen == [{"encoding": "utf-8"}]


# ── the command line of the Verity survey ───────────────────────────────────────────────────────────
def _survey(monkeypatch, report):
    seen = []

    async def fake(*args):
        seen.append(args)
        return report

    monkeypatch.setattr(psv, "survey", fake)
    return seen


def test_the_survey_gets_each_option_of_the_command_line(monkeypatch, capsys):
    seen = _survey(monkeypatch, {"left_clean": {"still_active": []}})
    psv.main(["--address", "AA:BB"])
    psv.main(["--address", "AA:BB", "--adapter", "hci1", "--meas", "acc", "--record-seconds", "9"])
    psv.main(["--address", "AA:BB", "--pull-dir", "/x", "--no-write"])
    capsys.readouterr()
    assert seen == [
        ("AA:BB", None, pmd.PPG, 25.0, None, True),
        ("AA:BB", "hci1", pmd.ACC, 9.0, None, True),
        ("AA:BB", None, pmd.PPG, 25.0, "/x", False),
    ]


def test_an_unknown_measurement_is_a_usage_error(monkeypatch, capsys):
    seen = _survey(monkeypatch, {})
    with pytest.raises(SystemExit) as e:
        psv.main(["--address", "AA:BB", "--meas", "none"])
    assert e.value.code == 2 and seen == []
    assert "invalid choice: 'none'" in capsys.readouterr().err


def test_the_help_says_what_the_survey_does_and_which_option_is_read_only(capsys):
    with pytest.raises(SystemExit):
        psv.main(["--help"])
    text = " ".join(capsys.readouterr().out.split())
    assert "Full Verity survey: identity, capability, record, pull, decode" in text
    assert "pull recordings here and decode them" in text
    assert "read-only: skip the recording phase" in text


def test_the_survey_report_is_indented_json_in_utf8_and_a_date_is_its_text(monkeypatch, tmp_path, capsys):
    _survey(monkeypatch, {"at": _LOCAL, "left_clean": {"still_active": []}})
    seen = _spy_open(monkeypatch, psv)
    path = tmp_path / "r.json"
    psv.main(["--address", "AA:BB", "--json", str(path)])
    want = json.dumps({"at": str(_LOCAL), "left_clean": {"still_active": []}}, indent=2) + "\n"
    assert capsys.readouterr().out == want
    assert path.read_text(encoding="utf-8") == want
    assert seen == [{"encoding": "utf-8"}]
