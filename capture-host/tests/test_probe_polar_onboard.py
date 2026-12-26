# tepna-capture — tests/test_probe_polar_onboard.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
#
# The Phase-0 recon probe (POLAR-ONBOARD-BACKUP). It is a hand-run tool, but every answer it produces
# feeds a design decision, so its decision logic is worth pinning — particularly the three places it is
# required to say UNKNOWN rather than pick a plausible value, which is the failure this whole probe
# exists to avoid making on the user's behalf.

import time
import asyncio
import datetime as _dt

import pytest

import probe_polar_onboard as probe


def _run(coro):
    return asyncio.run(coro)


# ── the version gate ─────────────────────────────────────────────────────────────────────────────────


def test_parse_fw_reads_a_dotted_version():
    assert probe.parse_fw("3.0.16") == (3, 0, 16)
    assert probe.parse_fw("  2.1.0 ") == (2, 1, 0)


def test_parse_fw_returns_none_for_anything_that_is_not_one():
    for bad in (None, "", "   ", "v3.0.16", "3.0.16-beta", "unknown", "3..0"):
        assert probe.parse_fw(bad) is None, f"{bad!r} parsed as a version"


def test_offline_support_is_tri_state_and_unknown_is_not_false():
    """THE honesty rule. 'The firmware could not be read' and 'the firmware is too old' are different
    facts and only one of them abandons the design."""
    assert probe.offline_supported((3, 0, 16)) is True
    assert probe.offline_supported((2, 1, 0)) is True, "the floor itself qualifies"
    assert probe.offline_supported((2, 0, 9)) is False
    assert probe.offline_supported(None) is None, "unknown must NOT collapse to False"


# ── the capacity picture ─────────────────────────────────────────────────────────────────────────────

_FS = [
    ("/U/0/20260716/E/170114/SAMPLES.BPB", 12000, False),
    ("/U/0/20260716/E/170114/TSESS.BPB", 300, False),
    ("/U/0/20260729/R/031500/SAMPLES.BPB", 8000, False),
    ("/SYS/BT/0/BOND.BPB", 90, False),
    ("/SYSLOG.BPB", 1500, False),
    ("/U/0/20260716/E/170114/", 0, True),  # directories must not be counted twice
]
_NO_SESSION = [("/SYS/BT/0/BOND.BPB", 90, False), ("/U/", 0, True)]


def test_summarize_counts_recording_sessions_not_files():
    got = probe.summarize_fs(_FS)
    assert got["n_sessions"] == 2
    assert got["sessions"] == ["/U/0/20260716/E/170114", "/U/0/20260729/R/031500"]


def test_summarize_separates_recording_bytes_from_system_bytes():
    """A total that quietly excludes things is how a capacity figure becomes a wrong number, so both
    are reported and the total is their sum."""
    got = probe.summarize_fs(_FS)
    assert got["recording_bytes"] == 20300
    assert got["system_bytes"] == 1590
    assert got["total_bytes"] == 21890


def test_summarize_of_no_entries_says_that_nothing_was_listed():
    got = probe.summarize_fs([])
    assert got == {
        "sessions": [],
        "n_sessions": 0,
        "recording_bytes": 0,
        "system_bytes": 0,
        "total_bytes": 0,
        "unsized_entries": 0,
        "entries_listed": 0,
        "truncated_dirs": [],
    }


def test_a_user_file_outside_a_session_directory_counts_its_bytes_but_is_not_a_session():
    """`/U/0/USERID.BPB` is user-area data, not a recording. Its bytes are real (they occupy the same
    flash the limit is measured against) but calling it a session would over-count the thing that
    blocks the H10's single slot."""
    got = probe.summarize_fs([("/U/0/USERID.BPB", 40, False)])
    assert got["recording_bytes"] == 40
    assert got["n_sessions"] == 0 and got["sessions"] == []


def test_a_negative_or_missing_size_never_subtracts_from_the_total():
    got = probe.summarize_fs(
        [("/U/0/20260716/E/170114/A.BPB", None, False), ("/U/0/20260716/E/170114/B.BPB", -5, False)]
    )
    assert got["recording_bytes"] == 0


# ── the clock offset ─────────────────────────────────────────────────────────────────────────────────


def test_clock_offset_is_signed_seconds():
    d = _dt.datetime(2026, 8, 1, 23, 0, 5)
    h = _dt.datetime(2026, 8, 1, 23, 0, 0)
    assert probe.clock_offset_sec(d, h) == 5.0
    assert probe.clock_offset_sec(h, d) == -5.0


def test_an_unreadable_device_clock_is_none_never_zero():
    """0.0 reads as 'perfectly in sync'. The truth is 'not measured', and the correction scheme the
    brief describes depends on telling those apart."""
    h = _dt.datetime(2026, 8, 1, 23, 0, 0)
    assert probe.clock_offset_sec(None, h) is None
    assert probe.clock_offset_sec(h, None) is None


# ── the verdict ──────────────────────────────────────────────────────────────────────────────────────


def test_a_clear_supported_device_has_no_blockers():
    v = probe.verdict(True, probe.summarize_fs(_NO_SESSION))
    assert v["offline_recording_supported"] is True
    assert v["flash_is_clear"] is True
    assert v["blockers"] == []


def test_an_existing_session_is_a_blocker_because_the_h10_holds_only_one():
    v = probe.verdict(True, probe.summarize_fs(_FS))
    assert v["flash_is_clear"] is False
    assert len(v["blockers"]) == 1 and "already on flash" in v["blockers"][0]


def test_old_firmware_and_a_stale_session_are_reported_as_two_separate_blockers():
    v = probe.verdict(False, probe.summarize_fs(_FS))
    assert len(v["blockers"]) == 2
    assert v["blockers"][0] == "firmware below the 2.1.0 offline-recording floor"


def test_unknown_firmware_is_its_own_blocker_and_says_UNKNOWN_not_absent():
    v = probe.verdict(None, probe.summarize_fs(_NO_SESSION))
    assert v["offline_recording_supported"] is None
    assert v["blockers"] == ["firmware could not be read — capability UNKNOWN, not absent"]


# ── the flow, over injected fakes (no radio) ─────────────────────────────────────────────────────────


class _FakeFs:
    def __init__(self, when=_dt.datetime(2026, 8, 1, 23, 0, 3), entries=()):
        self._when, self._entries = when, entries
        self.truncated_dirs: list[str] = []  # as `PolarPsFtp`: the walk fills it

    async def __aenter__(self):
        return self

    async def __aexit__(self, *a):
        return False

    async def get_local_time(self):
        return self._when

    async def walk(self, _path="/"):
        for e in self._entries:
            yield e


class _FakeClient:
    def __init__(self, fw=b"3.0.16", raises=False):
        self._fw, self._raises = fw, raises

    async def __aenter__(self):
        return self

    async def __aexit__(self, *a):
        return False

    async def read_gatt_char(self, _uuid):
        if self._raises:
            raise RuntimeError("characteristic not found")
        return self._fw


def test_the_probe_assembles_a_full_picture(monkeypatch):
    out = _run(
        probe.probe("AA:BB:CC:DD:E0:15", "hci0", _fs=lambda: _FakeFs(entries=_FS), _client=lambda: _FakeClient())
    )
    assert out["address"] == "AA:BB:CC:DD:E0:15" and out["hci"] == "hci0"
    assert out["firmware"] == "3.0.16" and out["firmware_parsed"] == [3, 0, 16]
    assert out["offline_supported"] is True
    assert out["filesystem"]["n_sessions"] == 2
    assert out["clock_offset_sec"] is not None
    assert out["verdict"]["flash_is_clear"] is False


def test_an_unreadable_firmware_characteristic_degrades_to_UNKNOWN_visibly():
    """The probe must not fail the run over it, and must not silently report 'unsupported' either —
    it records the error and grades the capability unknown."""
    out = _run(probe.probe("AA:BB", None, _fs=lambda: _FakeFs(), _client=lambda: _FakeClient(raises=True)))
    assert out["firmware"] is None
    assert "firmware_error" in out and "not found" in out["firmware_error"]
    assert out["offline_supported"] is None
    assert out["verdict"]["offline_recording_supported"] is None


def test_a_device_that_will_not_report_its_clock_yields_a_null_offset():
    out = _run(probe.probe("AA:BB", None, _fs=lambda: _FakeFs(when=None), _client=lambda: _FakeClient()))
    assert out["device_time"] is None
    assert out["clock_offset_sec"] is None, "an unmeasured offset must never render as 0.0"


def test_main_prints_json_and_exits_zero(capsys, monkeypatch):
    import json as _json

    async def fake_probe(address, adapter=None, **kw):
        return {"address": address, "hci": adapter, "verdict": {"blockers": []}}

    monkeypatch.setattr(probe, "probe", fake_probe)
    assert probe.main(["--address", "AA:BB", "--adapter", "hci1"]) == 0
    out = _json.loads(capsys.readouterr().out)
    assert out["address"] == "AA:BB" and out["hci"] == "hci1"


def test_an_UNSIZED_entry_is_counted_not_read_as_zero_bytes():
    """ABSENCE-SURVEY 7fc0ece58810: no size and the -1 of an unlistable directory are not 0 bytes."""
    got = probe.summarize_fs(
        [
            ("/U/0/20260901/R/120000/A.REC", 100, False),
            ("/U/0/20260901/R/120000/B.REC", None, False),
            ("/SYS/X", -1, False),
        ]
    )
    assert got["recording_bytes"] == 100 and got["system_bytes"] == 0 and got["total_bytes"] == 100
    assert got["unsized_entries"] == 2


def test_a_directory_entry_is_skipped_and_the_scan_continues():
    got = probe.summarize_fs([("/U/0/d/E/t/f", 7, True), ("/U/0/d/E/t/g", 9, False)])
    assert got["recording_bytes"] == 9 and got["n_sessions"] == 1


def test_a_ZERO_byte_file_is_sized_not_unsized():
    """0 is a legal size: the file exists and holds nothing. Only None and the -1 error row are unsized."""
    got = probe.summarize_fs([("/U/0/20260901/R/120000/Z.REC", 0, False)])
    assert got["unsized_entries"] == 0 and got["n_sessions"] == 1 and got["total_bytes"] == 0


# ── Tern batch 40 unit M7 (probe_polar_onboard r35, F1-F7) ───────────────────────────────────────────


class _RecFs(_FakeFs):
    """A `_FakeFs` that records the root `probe` walks."""

    def __init__(self, seen, **kw):
        super().__init__(**kw)
        self._seen = seen

    async def walk(self, path="/"):
        self._seen.append(path)
        async for e in super().walk(path):
            yield e


class _RecClient(_FakeClient):
    """A `_FakeClient` that records the characteristic `probe` reads."""

    def __init__(self, seen, **kw):
        super().__init__(**kw)
        self._seen = seen

    async def read_gatt_char(self, uuid):
        self._seen.append(uuid)
        return await super().read_gatt_char(uuid)


def test_F1_exactly_one_stale_session_is_not_a_clear_flash():
    """The H10 holds exactly one session, so ONE is already a blocker. `> 0` to `> 1` read it as clear."""
    one = [("/U/0/20260716/E/170114/SAMPLES.BPB", 12000, False)]
    fs = probe.summarize_fs(one)
    assert fs["n_sessions"] == 1
    v = probe.verdict(True, fs)
    assert v["flash_is_clear"] is False
    assert len(v["blockers"]) == 1 and "already on flash" in v["blockers"][0]


def test_F3_the_verdict_sits_beside_offline_supported_in_one_run():
    out = _run(probe.probe("AA:BB", None, _fs=lambda: _FakeFs(entries=_FS), _client=lambda: _FakeClient()))
    assert out["offline_supported"] is True
    assert out["verdict"]["offline_recording_supported"] is out["offline_supported"]
    assert out["verdict"]["flash_is_clear"] is False
    old = _run(probe.probe("AA:BB", None, _fs=lambda: _FakeFs(), _client=lambda: _FakeClient(fw=b"2.0.0")))
    assert old["offline_supported"] is False and old["verdict"]["offline_recording_supported"] is False
    unread = _run(probe.probe("AA:BB", None, _fs=lambda: _FakeFs(), _client=lambda: _FakeClient(raises=True)))
    assert unread["offline_supported"] is None and unread["verdict"]["offline_recording_supported"] is None


def test_F4_the_clock_offset_is_rounded_to_milliseconds_and_the_sign_is_device_minus_host():
    h = _dt.datetime(2026, 8, 1, 23, 0, 0)
    assert probe.clock_offset_sec(h + _dt.timedelta(seconds=5.4), h) == 5.4
    assert probe.clock_offset_sec(h + _dt.timedelta(seconds=5, microseconds=400600), h) == 5.401
    assert probe.clock_offset_sec(h - _dt.timedelta(seconds=5.4), h) == -5.4


def test_F4_F5_the_probe_reports_a_5_point_4_second_offset_with_both_clock_keys(monkeypatch):
    import types

    host = _dt.datetime(2026, 8, 1, 23, 0, 0)
    device = host + _dt.timedelta(seconds=5.4)

    class _Clock:
        @staticmethod
        def now(tz):
            assert tz is _dt.timezone.utc, "the device runs on UTC, so the host clock is read as UTC"
            return host.replace(tzinfo=tz)

    monkeypatch.setattr(probe, "_dt", types.SimpleNamespace(datetime=_Clock, timezone=_dt.timezone))
    out = _run(probe.probe("AA:BB", None, _fs=lambda: _FakeFs(when=device), _client=lambda: _FakeClient()))
    assert out["clock_offset_sec"] == 5.4
    assert out["device_time"] == device.isoformat()
    assert out["host_time_utc"] == host.isoformat()


def test_F5_an_unreadable_device_clock_leaves_device_time_None_and_the_offset_None():
    out = _run(probe.probe("AA:BB", None, _fs=lambda: _FakeFs(when=None), _client=lambda: _FakeClient()))
    assert out["device_time"] is None and out["clock_offset_sec"] is None
    assert out["host_time_utc"]


def test_F6_the_probe_walks_from_the_root_and_reads_the_firmware_characteristic():
    walked, read = [], []
    _run(probe.probe("AA:BB", None, _fs=lambda: _RecFs(walked), _client=lambda: _RecClient(read)))
    assert walked == ["/"]
    assert read == ["00002a26-0000-1000-8000-00805f9b34fb"]


def test_F7_main_without_an_address_exits_2():
    import pytest

    with pytest.raises(SystemExit) as e:
        probe.main([])
    assert e.value.code == 2


def test_F2_the_default_wiring_builds_the_psftp_and_bleak_clients_for_the_adapter(monkeypatch):
    """`probe` builds both transports itself when none is injected. The pragma keeps the block out of the
    coverage count, so this is the only thing that pins the bleak `bluez` shape and the PsFtp arguments."""
    import sys
    import types

    built = {}

    class _Ps(_FakeFs):
        def __init__(self, address, adapter=None):
            super().__init__()
            built.setdefault("ps", []).append((address, adapter))

    class _Bleak(_FakeClient):
        def __init__(self, address, **kw):
            super().__init__()
            built.setdefault("bleak", []).append((address, kw))

    monkeypatch.setitem(sys.modules, "polar_psftp", types.SimpleNamespace(PolarPsFtp=_Ps))
    monkeypatch.setitem(sys.modules, "bleak", types.SimpleNamespace(BleakClient=_Bleak))
    _run(probe.probe("AA:BB", "hci1"))
    _run(probe.probe("CC:DD"))
    assert built["ps"] == [("AA:BB", "hci1"), ("CC:DD", None)]
    assert built["bleak"] == [("AA:BB", {"bluez": {"adapter": "hci1"}}), ("CC:DD", {"bluez": {}})]
    # One injected transport leaves the other to be built.
    built.clear()
    _run(probe.probe("AA:BB", "hci1", _fs=_FakeFs))
    assert list(built) == ["bleak"]
    built.clear()
    _run(probe.probe("AA:BB", "hci1", _client=_FakeClient))
    assert list(built) == ["ps"]


def test_a_session_whose_files_have_no_size_is_still_a_session():
    """API sweep, 2026-12-13 — probe_polar_onboard.py `summarize_fs`. Session membership is read from the
    path; only the byte totals need a size. An unsized file in a recording directory is a session seen,
    never "no session present"."""
    got = probe.summarize_fs([("/U/0/2026-01-01/E/22-00/x.dat", None, False)])
    assert got["n_sessions"] == 1 and got["sessions"] == ["/U/0/2026-01-01/E/22-00"]
    assert got["unsized_entries"] == 1 and got["recording_bytes"] == 0


def test_a_walk_that_could_not_size_every_entry_does_not_certify_a_clear_flash():
    """API sweep, 2026-12-13 — probe_polar_onboard.py `verdict`. Zero sessions over a walk with unsized
    entries is incomplete coverage, not a clear flash: the claim is unknown and a blocker names why."""
    v = probe.verdict(True, {"n_sessions": 0, "unsized_entries": 1})
    assert v["flash_is_clear"] is None
    assert len(v["blockers"]) == 1 and "could not size 1" in v["blockers"][0]
    seen = probe.verdict(True, {"n_sessions": 1, "unsized_entries": 1})
    assert seen["flash_is_clear"] is False and len(seen["blockers"]) == 1  # a seen session still blocks


@pytest.mark.parametrize("tz, zone_sec", [("UTC", 0.0), ("Etc/GMT+5", -18000.0), ("Etc/GMT-2", 7200.0)])
def test_U36_4_PLANT_the_zone_of_the_host_is_not_a_clock_error(monkeypatch, tz, zone_sec):
    """Dipper, board #19556. The daemon sets each Polar to UTC; a host at UTC-5 read 18000 s of error."""
    in_sync = _dt.datetime.now(_dt.timezone.utc).replace(tzinfo=None)
    monkeypatch.setenv("TZ", tz)
    time.tzset()
    try:
        out = _run(probe.probe("AA:BB", None, _fs=lambda: _FakeFs(when=in_sync), _client=lambda: _FakeClient()))
    finally:
        monkeypatch.undo()
        time.tzset()
    assert abs(out["clock_offset_sec"]) < 5
    assert out["host_utc_offset_sec"] == zone_sec


def test_the_zone_offset_is_the_one_of_the_same_moment_as_the_host_time(monkeypatch):
    """The offset of a zone changes with the date, so it is read at the published host time."""
    asked = []
    real = time.localtime
    monkeypatch.setattr(probe.time, "localtime", lambda at=None: asked.append(at) or real(at))
    out = _run(probe.probe("AA:BB", None, _fs=_FakeFs, _client=_FakeClient))
    host = _dt.datetime.fromisoformat(out["host_time_utc"]).replace(tzinfo=_dt.timezone.utc)
    assert asked == [host.timestamp()]


def test_a_firmware_string_with_a_byte_that_is_not_text_is_still_shown():
    out = _run(probe.probe("AA:BB", None, _fs=_FakeFs, _client=lambda: _FakeClient(fw=b"3.0.16\xff")))
    assert out["firmware"] == "3.0.16\ufffd" and "firmware_error" not in out


# ── Wren, board #27544 B1: a list that arrived short is not a clear flash ────────────────────────────


def _dir_record(name, size=0):
    n = name.encode()
    body = bytes([0x0A, len(n)]) + n + bytes([0x10, size])
    return bytes([0x0A, len(body)]) + body


def _tree():
    day = "/U/0/20990101/"
    return {
        "/": _dir_record("U/"),
        "/U/": _dir_record("0/"),
        "/U/0/": _dir_record("A.BPB", 9) + _dir_record("20990101/"),
        day: _dir_record("E/"),
        day + "E/": _dir_record("010101/"),
        day + "E/010101/": _dir_record("S.BPB", 100),
    }


def _probe_over(tree):
    """The REAL `PolarPsFtp.walk` over made-up directory replies: the fake is the transfer alone."""
    import polar_psftp

    class _Fs(polar_psftp.PolarPsFtp):
        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def get_local_time(self):
            return None

        async def get(self, path, *a, **k):
            return tree[path]

    return _run(probe.probe("AA:BB", None, _fs=lambda: _Fs("AA:BB"), _client=_FakeClient))


def test_B1_control_a_whole_walk_sees_the_session():
    out = _probe_over(_tree())
    assert out["filesystem"]["sessions"] == ["/U/0/20990101/E/010101"]
    assert out["filesystem"]["truncated_dirs"] == [] and out["filesystem"]["entries_listed"] == 7
    assert out["verdict"]["flash_is_clear"] is False


def test_B1_PLANT_a_cut_list_that_hides_the_session_is_UNKNOWN_not_clear():
    tree = _tree()
    tree["/U/0/"] = tree["/U/0/"][:-4]
    out = _probe_over(tree)
    assert out["filesystem"]["n_sessions"] == 0, "the plant must hide the session, or it proves nothing"
    assert out["filesystem"]["truncated_dirs"] == ["/U/0/"]
    assert out["verdict"]["flash_is_clear"] is None
    assert out["verdict"]["blockers"] == ["the list of /U/0/ arrived cut short — flash state UNKNOWN, not clear"]


def test_B1_PLANT_an_empty_root_is_UNKNOWN_not_clear():
    out = _probe_over({"/": b""})
    assert out["verdict"]["flash_is_clear"] is None
    assert out["verdict"]["blockers"] == [
        "the root listed no entry, which an empty reply gives too — flash state UNKNOWN, not clear"
    ]


def test_B1_a_session_that_was_seen_still_blocks_beside_a_cut_list():
    v = probe.verdict(True, probe.summarize_fs(_FS, ["/U/", "/SYS/"]))
    assert v["flash_is_clear"] is False and len(v["blockers"]) == 1


def test_B1_each_gap_of_the_walk_is_its_own_blocker():
    v = probe.verdict(True, probe.summarize_fs([("/SYS/X", -1, False)], ["/U/", "/SYS/"]))
    assert v["flash_is_clear"] is None
    assert v["blockers"] == [
        "the flash walk could not size 1 entries — flash state UNKNOWN, not clear",
        "the list of /U/, /SYS/ arrived cut short — flash state UNKNOWN, not clear",
    ]
