# tepna-capture — tests/test_batch48_m11_survivors.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""Tern batch 48 · M11 — one test per surviving mutant in Shrike item 46-50 (rows 18-19).

Each test calls the real code and reads a value. The code at each site is correct; the suite did not
look. F1-F4 are `status_union.py`, F5 `blind_spots.py`, F8 `mutation_triage.py`, F9
`probe_oxyii_0x03.py`, F10 `sdnotify.py`.
"""

import json
import os
import socket
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import blind_spots as BSP  # noqa: E402
import mutation_triage as MT  # noqa: E402
import probe_oxyii_0x03 as probe  # noqa: E402
import sdnotify  # noqa: E402
import status_union as SU  # noqa: E402


# ── status_union.py F1-F4 ─────────────────────────────────────────────────────────────────────────


def test_f1_a_heartbeat_ahead_of_now_reads_age_zero_never_negative():
    h = SU.instance_health({"heartbeat_ms": 5_000}, now_ms=1_000)
    assert h == {"state": "live", "age_ms": 0}


def test_f2_the_stale_boundary_is_exclusive():
    at = SU.instance_health({"heartbeat_ms": 0}, now_ms=SU.STALE_AFTER_MS)
    over = SU.instance_health({"heartbeat_ms": 0}, now_ms=SU.STALE_AFTER_MS + 1)
    assert at == {"state": "live", "age_ms": SU.STALE_AFTER_MS}
    assert over == {"state": "stale", "age_ms": SU.STALE_AFTER_MS + 1}


def test_f3_device_count_is_the_length_of_the_devices_list_and_zero_without_one(tmp_path):
    (tmp_path / "captures").mkdir()
    doc = {"heartbeat_ms": 1_000, "devices": [{"name": "a"}, {"name": "b"}]}
    (tmp_path / "captures" / "status.json").write_text(json.dumps(doc))
    assert SU.merge(str(tmp_path), None, now_ms=1_000)["instances"]["(single)"]["device_count"] == 2
    (tmp_path / "captures" / "status.json").write_text(json.dumps({"heartbeat_ms": 1_000}))
    assert SU.merge(str(tmp_path), None, now_ms=1_000)["instances"]["(single)"]["device_count"] == 0


def test_f4_a_non_empty_list_at_the_top_level_is_dead():
    assert SU.instance_health([1, 2], now_ms=1_000) == {"state": "dead", "age_ms": None}


# ── blind_spots.py F5 ─────────────────────────────────────────────────────────────────────────────


def test_f5_a_cls_binding_is_not_a_dropped_argument():
    src = "def test_x():\n    class D:\n        @classmethod\n        def make(cls, x):\n            return x\n"
    assert BSP.analyze(src) == []


# ── mutation_triage.py F8 ─────────────────────────────────────────────────────────────────────────


def test_f8_sys_exit_is_not_a_message_call_but_sys_stdout_write_is():
    assert MT.message_call_lines("import sys\nsys.exit(1)\n") == frozenset()
    assert MT.message_call_lines("import sys\nsys.stdout.write('x')\n") == frozenset({2})


# ── probe_oxyii_0x03.py F9 ────────────────────────────────────────────────────────────────────────


def test_f9_a_step_larger_than_the_declared_count_is_not_a_match():
    samples = [
        {"t": 0.0, "count": 10, "body_len": 10, "markers": 0, "isolated": 0, "hdr0": 0},
        {"t": 0.2, "count": 10, "body_len": 10, "markers": 0, "isolated": 0, "hdr0": 100},
    ]
    s = probe.header_word_stats(samples)
    assert s["header_pairs"] == 1
    assert s["header_steps_matching_count"] == 0
    assert s["header_position_share"] == 0.0
    assert s["header_reading"] == "not-a-position"


# ── sdnotify.py F10 ───────────────────────────────────────────────────────────────────────────────


def test_f10_a_non_ascii_status_is_sent_as_utf8_and_never_raises(tmp_path, monkeypatch):
    sock_path = str(tmp_path / "notify.sock")
    srv = socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM)
    srv.bind(sock_path)
    srv.settimeout(2)
    try:
        monkeypatch.setenv("NOTIFY_SOCKET", sock_path)
        assert sdnotify.sd_notify("STATUS=rMSSD 42 ms · ok") is True
        assert srv.recv(64) == "STATUS=rMSSD 42 ms · ok".encode("utf-8")
    finally:
        srv.close()
