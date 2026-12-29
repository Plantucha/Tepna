# tepna-capture — tests/test_capture_status.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# Branch coverage for the capture-status renderer + its injectable fetch. No network — the fetch seam
# is a fake, and render() is a pure function of a /api/state dict.

import pytest

import capture_status as C


def _state():
    """The live box's real shape: bus KEYS carry device tags (`acc_h10`, `ppg_vs`, bare `ecg`) while the
    configured stream NAMES are bare (`acc`, `ppg`, `ecg`), and the daemon says which device OWNS each
    key. This fixture used to spell keys equal to names, which made the old equality join look right —
    it was the accident residue 2026-09-05-capture-status-joins-two-key-namespaces measured, pinned as
    the world by the test that should have caught it."""
    return {
        "adapter": "AA:BB:CC:DD:E0:1F",
        "streams": [
            {"key": "ecg", "active": True, "effFs": 130.2, "health": "ok", "device": "Polar H10"},
            {"key": "acc_h10", "active": True, "effFs": 52.1, "health": "ok", "device": "Polar H10"},
            {"key": "ppg_vs", "active": False, "effFs": None, "health": "idle", "device": "Verity"},
        ],
        "devices": [
            {  # streaming, all extras present
                "name": "Polar H10",
                "streams": ["ecg", "acc"],
                "connected": True,
                "worn": True,
                "rssi": -55,
                "battery": 80,
                "last_sample": 123.0,
                "last_error": None,
            },
            {  # connected but idle stream + last_error + no extras
                "name": "Verity",
                "streams": ["ppg"],
                "connected": True,
                "last_error": "timed out",
            },
            {  # offline, no streams, name missing -> device_id
                "device_id": "S8AW2100",
                "connected": False,
                "streams": [],
            },
            {  # name AND device_id missing -> "?"
                "connected": False,
            },
        ],
        "cpap": {"enabled": True, "state": "idle", "at_hour": 13},
    }


def test_render_streaming_count_and_states():
    out = C.render(_state())
    assert "1/4 device(s) STREAMING" in out  # only H10 has an active stream
    assert "Polar H10" in out and "STREAMING" in out
    assert "Verity" in out and "connected (idle)" in out
    assert "S8AW2100" in out and "OFFLINE" in out  # name fell back to device_id
    assert "?" in out  # nameless + idless device


def test_render_extras_and_streams_and_error():
    out = C.render(_state())
    assert "worn=True" in out and "rssi=-55" in out and "batt=80" in out and "last_sample=123.0" in out
    assert "ecg" in out and "effFs=130.2" in out and "health=ok" in out
    assert "last_error: timed out" in out


def test_render_cpap_line():
    assert "CPAP: idle (enabled=True, SD harvest 13:00)" in C.render(_state())


def test_render_no_cpap_and_missing_streams_key():
    """Used to assert `connected (idle)` and an `active=None` line for the unmatched name `k` — the exact
    rendering residue 2026-09-05-capture-status-joins-two-key-namespaces calls out, because it is
    indistinguishable from a stream that is genuinely idle. Deliberately changed: with no streams
    published at all, the name is UNMATCHED and the line says the daemon reported no ownership."""
    st = {"adapter": "AA", "devices": [{"name": "X", "connected": True, "streams": ["k"]}]}
    out = C.render(st)  # no top-level "streams", no "cpap"
    assert "0/1 device(s) STREAMING" in out
    assert "X" in out and "connected (UNMATCHED)" in out
    assert "CPAP" not in out
    assert "UNMATCHED 1 configured: k" in out  # the name still renders, as what it is
    assert "active=None" not in out


def test_render_empty():
    out = C.render({})
    assert "0/0 device(s) STREAMING" in out


# --- fetch_state ------------------------------------------------------------------------


class _Resp:
    def __init__(self, data):
        self._data = data

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def read(self):
        return self._data


def test_fetch_state_parses_json():
    got = C.fetch_state("http://x/api/state", opener=lambda url, timeout: _Resp(b'{"adapter":"AA"}'))
    assert got["adapter"] == "AA"


# --- main -------------------------------------------------------------------------------


def test_main_success(capsys):
    rc = C.main(["--url", "http://x/api/state"], fetch=lambda url: {"adapter": "AA", "devices": []})
    assert rc == 0
    assert "CAPTURE STATUS" in capsys.readouterr().out


def test_main_asks_the_port_of_the_daemon_when_no_url_is_given(capsys):
    """Port 80 belongs to a web server in front of the page, and a password there stops this tool."""
    asked = []

    def fetch(url):
        asked.append(url)
        return {"adapter": "AA", "devices": []}

    assert C.main([], fetch=fetch) == 0
    assert asked == ["http://127.0.0.1:8760/api/state"]
    assert "CAPTURE STATUS" in capsys.readouterr().out


def test_the_help_of_the_tool_says_what_it_prints(capsys):
    with pytest.raises(SystemExit) as stop:
        C.main(["--help"])
    assert stop.value.code == 0
    assert "live capture status from /api/state" in " ".join(capsys.readouterr().out.split())


def test_main_fetch_error(capsys):
    def boom(_url):
        raise OSError("connection refused")

    rc = C.main(["--url", "http://x/api/state"], fetch=boom)
    assert rc == 1
    assert "could not read" in capsys.readouterr().err


def test_the_default_address_is_the_daemon_and_not_the_web_server():
    """The web server on port 80 asks for a password on each site, so the default address gave a 401."""
    asked = []

    def fetch(url):
        asked.append(url)
        return {"adapter": "AA", "devices": []}

    assert C.main([], fetch=fetch) == 0
    assert asked == ["http://127.0.0.1:8760/api/state"]


# ── ownership, not spelling (residue 2026-09-05-capture-status-joins-two-key-namespaces) ──────────────
def _own(key, device, active):
    return {"key": key, "active": active, "effFs": None, "health": None, "device": device}


def test_a_device_whose_keys_share_NO_spelling_with_its_names_is_STREAMING():
    """THE PLANT. On the live box the Verity's configured names are `acc ppg ppi` and its bus keys are
    `acc_vs ppg_vs ppi_vs`: zero equality matches, so it rendered `connected (idle)` while writing
    16.8 MB. Ownership joins it."""
    st = {
        "streams": [_own("acc_vs", "Verity", True), _own("ppg_vs", "Verity", False)],
        "devices": [{"name": "Verity", "connected": True, "streams": ["acc", "ppg", "ppi"]}],
    }
    out = C.render(st)
    assert "Verity" in out and "STREAMING" in out and "1/1 device(s) STREAMING" in out
    assert "acc_vs" in out and "idle" not in out.split("Verity")[1].split("\n")[0]


def test_spelling_alone_never_joins_a_stream_to_a_device():
    """A key that happens to EQUAL a configured name — the two accidental matches on the live box — must
    not attach to that device when another device owns it. That accident was the only thing keeping the
    old headline partly true, and it flips on the next tidy-up of key names."""
    st = {
        "streams": [_own("ecg", "Other", True)],
        "devices": [
            {"name": "H10", "connected": True, "streams": ["ecg"]},
            {"name": "Other", "connected": True, "streams": ["x"]},
        ],
    }
    out = C.render(st)
    h10 = out.split("  H10")[1].split("\n")[0]
    assert "STREAMING" not in h10 and "UNMATCHED" in h10
    assert "1/2 device(s) STREAMING" in out  # Other, via ownership


def test_unmatched_names_are_said_to_be_UNMATCHED_not_rendered_as_idle():
    """`active=None` for an unmatched name is indistinguishable from a genuinely idle stream. Say which."""
    st = {
        "streams": [_own("acc_h10", "H10", True)],
        "devices": [
            {"name": "Ring", "connected": True, "streams": ["spo2", "ppg"]},
            {"name": "H10", "connected": True, "streams": ["acc"]},
        ],
    }
    out = C.render(st)
    ring = out.split("  Ring")[1]
    assert "connected (UNMATCHED)" in ring.split("\n")[0]
    assert "UNMATCHED 2 configured: spo2 ppg" in ring
    assert "no bus stream is owned by this device" in ring
    assert "active=None" not in out


def test_a_daemon_older_than_the_device_field_is_named_as_the_reason():
    """No ownership anywhere in the state means the daemon predates `streams[].device`. Every name is
    then unmatched, and the line says WHY rather than silently reviving the equality join."""
    st = {
        "streams": [{"key": "ecg", "active": True}],
        "devices": [{"name": "H10", "connected": True, "streams": ["ecg"]}],
    }
    out = C.render(st)
    assert "0/1 device(s) STREAMING" in out
    assert "connected (UNMATCHED)" in out
    assert "older than streams[].device" in out


def test_a_device_with_no_configured_streams_gets_no_unmatched_line():
    st = {"streams": [], "devices": [{"name": "Bare", "connected": True, "streams": []}]}
    out = C.render(st)
    assert "connected (idle)" in out and "UNMATCHED" not in out


def test_a_refused_harvest_hour_reads_as_not_stated_and_gives_its_reason():
    cpap = {"state": "error", "enabled": True, "at_hour": None, "detail": "cpap.at_hour=None is not a whole number"}
    want = "  CPAP: error (enabled=True, SD harvest hour not stated) — cpap.at_hour=None is not a whole number"
    assert want in C.render({**_state(), "cpap": cpap}).split("\n")


@pytest.mark.parametrize("extra", [{"state": "waiting", "detail": "a sensor streams"}, {"state": "error"}])
def test_a_harvest_line_gives_a_reason_only_for_an_error_that_has_one(extra):
    line = f"  CPAP: {extra['state']} (enabled=True, SD harvest 0:00)"
    assert line in C.render({**_state(), "cpap": {"enabled": True, "at_hour": 0, **extra}}).split("\n")


# ── the header, the device line and a stream with no key ────────────────────────────────────────────
def _two_streaming():
    return {
        "adapter": "AA:BB:CC:DD:E0:1F",
        "streams": [
            {"key": "ecg", "active": True, "effFs": 130.2, "health": "ok", "device": "A"},
            {"active": True, "effFs": 52.0, "health": "ok", "device": "B"},
        ],
        "devices": [{"name": "A", "streams": ["ecg"]}, {"name": "B", "streams": ["acc"]}],
    }


def test_the_header_names_the_adapter_and_counts_each_streaming_device():
    """The count adds one for each device. A count of 1 for two devices reads as a device that stopped."""
    assert C.render(_two_streaming()).splitlines()[0] == (
        "CAPTURE STATUS — adapter AA:BB:CC:DD:E0:1F — 2/2 device(s) STREAMING"
    )


def test_a_streaming_device_with_no_extras_prints_its_word_and_no_tail():
    lines = C.render(_two_streaming()).splitlines()
    assert lines[1] == f"  {'A':22} STREAMING"
    assert lines[2] == f"      {'ecg':9} active=True effFs=130.2 health=ok"


def test_a_stream_with_no_key_prints_a_blank_key_and_not_the_word_none():
    lines = C.render(_two_streaming()).splitlines()
    assert lines[4] == f"      {'':9} active=True effFs=52.0 health=ok"
