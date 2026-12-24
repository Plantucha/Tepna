# tepna-capture — tests/test_metrics_text.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""`GET /metrics` and its renderer: the `/api/state` payload as Prometheus text. Synthetic state only."""

import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import build_id  # noqa: E402
import metrics_text as M  # noqa: E402
from tests.test_webmon_api import _mk, _serve  # noqa: E402

FULL = {
    "heartbeat_ms": 1767225600000,
    "adapter_present": True,
    "devices": [
        {
            "name": "Polar H10 TEST0001",
            "model": "H10",
            "connected": True,
            "battery": 80,
            "rows_lost": 0,
            "fsync_max_ms": 12.5,
            "fsync_failures": 1,
            "retry": None,
        },
        {
            "name": "Ring ABCD0001",
            "model": "O2Ring-S",
            "connected": False,
            "battery": None,
            "rows_lost": None,
            "fsync_max_ms": None,
            "retry": {"attempt": 3, "why": "backoff", "wait_s": 20.5, "next_at_ms": 1},
        },
    ],
    "streams": [
        {"key": "ecg", "fs": 130, "effFs": 129.9, "active": True},
        {"key": "spo2", "fs": 1, "effFs": None, "active": False},
    ],
    "loop": {"lag_last_ms": 1.5, "lag_max_ms": 144.4, "stalls": 2, "ticks": 100},
    "storage": {"free_gb": 36.5, "total_gb": 232.2, "low": False},
    "host_clock": {"synchronized": True, "stratum": 1, "root_dispersion_ms": 0.125, "chrony_skew_ppm": -2.5},
    "live_loss": {"findings": [{"a": 1}], "open_files": 3},
}

EXPECTED = """# HELP tepna_build_info Code the daemon is running; the value is always 1.
# TYPE tepna_build_info gauge
tepna_build_info{git="a1b2c3d",dirty="false"} 1
# HELP tepna_heartbeat_ms Host clock at the last status round, floating wall-clock ms.
# TYPE tepna_heartbeat_ms gauge
tepna_heartbeat_ms 1767225600000
# HELP tepna_adapter_present 1 when the configured Bluetooth adapter is present.
# TYPE tepna_adapter_present gauge
tepna_adapter_present 1
# HELP tepna_device_connected 1 when the device has a live link.
# TYPE tepna_device_connected gauge
tepna_device_connected{name="Polar H10 TEST0001",model="H10"} 1
tepna_device_connected{name="Ring ABCD0001",model="O2Ring-S"} 0
# HELP tepna_device_battery_percent Battery level the device last reported, percent.
# TYPE tepna_device_battery_percent gauge
tepna_device_battery_percent{name="Polar H10 TEST0001",model="H10"} 80
# HELP tepna_device_rows_lost Rows the writer lost on the current link.
# TYPE tepna_device_rows_lost gauge
tepna_device_rows_lost{name="Polar H10 TEST0001",model="H10"} 0
# HELP tepna_device_fsync_max_ms Slowest disk barrier for this device, ms. It runs off the event loop.
# TYPE tepna_device_fsync_max_ms gauge
tepna_device_fsync_max_ms{name="Polar H10 TEST0001",model="H10"} 12.5
# HELP tepna_device_fsync_failures Disk barriers that failed on the current link.
# TYPE tepna_device_fsync_failures gauge
tepna_device_fsync_failures{name="Polar H10 TEST0001",model="H10"} 1
# HELP tepna_device_retry_attempt Reconnect attempt number while the runner waits.
# TYPE tepna_device_retry_attempt gauge
tepna_device_retry_attempt{name="Ring ABCD0001",model="O2Ring-S"} 3
# HELP tepna_device_retry_wait_seconds Length of the current reconnect wait, seconds.
# TYPE tepna_device_retry_wait_seconds gauge
tepna_device_retry_wait_seconds{name="Ring ABCD0001",model="O2Ring-S"} 20.5
# HELP tepna_stream_active 1 when the stream is carrying samples.
# TYPE tepna_stream_active gauge
tepna_stream_active{stream="ecg"} 1
tepna_stream_active{stream="spo2"} 0
# HELP tepna_stream_nominal_hz Nominal sample rate of the stream, Hz.
# TYPE tepna_stream_nominal_hz gauge
tepna_stream_nominal_hz{stream="ecg"} 130
tepna_stream_nominal_hz{stream="spo2"} 1
# HELP tepna_stream_effective_hz Measured sample rate of the stream, Hz.
# TYPE tepna_stream_effective_hz gauge
tepna_stream_effective_hz{stream="ecg"} 129.9
# HELP tepna_loop_lag_last_ms Event-loop lag at the last tick, ms.
# TYPE tepna_loop_lag_last_ms gauge
tepna_loop_lag_last_ms 1.5
# HELP tepna_loop_lag_max_ms Largest event-loop lag since the daemon started, ms.
# TYPE tepna_loop_lag_max_ms gauge
tepna_loop_lag_max_ms 144.4
# HELP tepna_loop_stalls Event-loop stalls since the daemon started.
# TYPE tepna_loop_stalls gauge
tepna_loop_stalls 2
# HELP tepna_loop_ticks Event-loop ticks since the daemon started.
# TYPE tepna_loop_ticks gauge
tepna_loop_ticks 100
# HELP tepna_storage_free_gigabytes Free space on the captures volume, GiB (1024^3 bytes).
# TYPE tepna_storage_free_gigabytes gauge
tepna_storage_free_gigabytes 36.5
# HELP tepna_storage_total_gigabytes Size of the captures volume, GiB (1024^3 bytes).
# TYPE tepna_storage_total_gigabytes gauge
tepna_storage_total_gigabytes 232.2
# HELP tepna_storage_low 1 when free space is below the retention floor.
# TYPE tepna_storage_low gauge
tepna_storage_low 0
# HELP tepna_host_clock_synchronized 1 when the host clock reports synchronised.
# TYPE tepna_host_clock_synchronized gauge
tepna_host_clock_synchronized 1
# HELP tepna_host_clock_stratum NTP stratum of the host clock.
# TYPE tepna_host_clock_stratum gauge
tepna_host_clock_stratum 1
# HELP tepna_host_clock_root_dispersion_ms Root dispersion of the host clock, ms.
# TYPE tepna_host_clock_root_dispersion_ms gauge
tepna_host_clock_root_dispersion_ms 0.125
# HELP tepna_host_clock_skew_ppm Frequency skew chrony reports for the host clock, ppm.
# TYPE tepna_host_clock_skew_ppm gauge
tepna_host_clock_skew_ppm -2.5
# HELP tepna_live_loss_findings Open live-loss findings.
# TYPE tepna_live_loss_findings gauge
tepna_live_loss_findings 1
# HELP tepna_live_loss_open_files Capture files the live-loss watch holds open.
# TYPE tepna_live_loss_open_files gauge
tepna_live_loss_open_files 3
"""


def test_a_full_state_renders_every_family_byte_for_byte():
    assert M.render(FULL, {"git": "a1b2c3d", "dirty": False}) == EXPECTED


def test_every_family_has_one_help_and_one_type_line():
    text = M.render(FULL, {"git": "a1b2c3d", "dirty": False})
    for name, (kind, _help) in M.FAMILIES.items():
        assert text.count(f"# TYPE {name} {kind}\n") == 1, name
        assert text.count(f"# HELP {name} ") == 1, name


def test_absence_writes_no_sample_and_no_header():
    """§∅: a None, a string, a NaN or an infinity is absent, never a 0, and a family with nothing
    to say this scrape writes no HELP or TYPE line."""
    state = {
        "heartbeat_ms": None,
        "adapter_present": "yes",
        "devices": [None, {"name": "D", "model": "M", "battery": float("nan"), "connected": None, "retry": "x"}],
        "streams": ["bad", {"key": "k", "fs": math.inf, "effFs": -math.inf, "active": None}],
        "loop": None,
        "storage": [],
        "host_clock": "absent",
        "live_loss": {"findings": "n/a", "open_files": None},
    }
    assert M.render(state) == "\n"
    assert M.samples(state) == []
    assert M.render({}) == "\n"
    assert M.render({"devices": None, "streams": None}) == "\n"


def test_numbers_bools_and_the_build_line():
    assert [M._num(v) for v in (True, False, 0, 7, 0.0, 2.5)] == [1, 0, 0, 7, 0.0, 2.5]
    assert [type(M._num(v)) for v in (True, 0.0)] == [int, float]
    assert [M._num(v) for v in (None, "1", math.nan, math.inf, [1], {})] == [None] * 6
    assert M.render({}, {"git": "x", "dirty": True}).splitlines()[2] == 'tepna_build_info{git="x",dirty="true"} 1'
    assert M.render({}, {"git": "x", "dirty": None}).splitlines()[2] == 'tepna_build_info{git="x",dirty="unknown"} 1'
    assert [M._dirty(v) for v in (True, False, None, 1, 0, "true")] == ["true", "false"] + ["unknown"] * 4
    assert M.render({}, {"git": None, "dirty": False}) == "\n"
    assert M.render({}, None) == "\n"
    assert M.render({}, "not a dict") == "\n"


def test_label_values_escape_backslash_quote_and_newline():
    state = {"devices": [{"name": 'a\\b"c\nd', "model": None, "connected": True}]}
    assert M.render(state).splitlines()[2] == 'tepna_device_connected{name="a\\\\b\\"c\\nd",model=""} 1'
    assert M._label(None) == "" and M._label(5) == "5"


def test_samples_keep_their_own_label_dicts():
    s = M.samples({"devices": [{"name": "A", "model": "M", "connected": True, "battery": 1}]})
    assert s == [
        ("tepna_device_connected", {"name": "A", "model": "M"}, 1),
        ("tepna_device_battery_percent", {"name": "A", "model": "M"}, 1),
    ]
    s[0][1]["name"] = "changed"
    assert s[1][1]["name"] == "A"


def test_the_endpoint_serves_the_state_as_exposition_text(tmp_path, monkeypatch):
    monkeypatch.setattr(build_id, "probe", lambda _d, **_k: {"git": "feedfac", "dirty": False, "started": 1.0})
    app, _cfg, st, *_ = _mk(tmp_path)
    st["heartbeat_ms"] = 1767225600000

    async def go(c):
        r = await c.get("/metrics")
        return r.status, r.headers["Content-Type"], await r.text()

    code, ctype, body = _serve(app, go)
    assert code == 200
    assert ctype == "text/plain; version=0.0.4; charset=utf-8"
    lines = body.splitlines()
    assert lines[:3] == [
        "# HELP tepna_build_info Code the daemon is running; the value is always 1.",
        "# TYPE tepna_build_info gauge",
        'tepna_build_info{git="feedfac",dirty="false"} 1',
    ]
    assert "tepna_heartbeat_ms 1767225600000" in lines
    assert body.endswith("\n")


def test_the_endpoint_and_api_state_read_one_payload(tmp_path, monkeypatch):
    """The monitor and a scraper must not disagree: render the JSON `/api/state` returned and compare."""
    monkeypatch.setattr(build_id, "probe", lambda _d, **_k: {"git": "feedfac", "dirty": True, "started": 1.0})
    app, _cfg, st, *_ = _mk(tmp_path)
    st["heartbeat_ms"] = 5

    async def go(c):
        state = await (await c.get("/api/state")).json()
        return state, await (await c.get("/metrics")).text()

    state, body = _serve(app, go)
    assert body == M.render(state, {"git": "feedfac", "dirty": True})
